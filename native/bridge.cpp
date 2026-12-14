// Linux x86-64. Compile against the headers that shipped with the installed SDK.
#include <arpa/inet.h>
#include <unistd.h>
#include <atomic>
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <mutex>
#include <sstream>
#include <stdexcept>
#include <string>
#include "HCISUPCMS.h"
#include "HCISUPStream.h"

namespace {
std::string device, deviceKey, address;
int channel, voiceChannel, stream, cmsPort, videoPort, voicePort;
std::atomic<LONG> online{-1}, keyed{-1}, active{-1};
std::atomic<LONG> previewSession{-1}, voiceSession{-1}, videoLink{-1}, voiceLink{-1};
std::atomic<unsigned> generation{0};
std::mutex audioOutput, videoOutput;

std::string setting(const char* name, const char* fallback = "") {
    const char* value = getenv(name);
    return value ? value : fallback;
}

int number(const char* name, int fallback) {
    const auto raw = setting(name, std::to_string(fallback).c_str());
    size_t end;
    const int value = std::stoi(raw, &end);
    if (end != raw.size() || value < 1 || value > 65535) throw std::runtime_error(name);
    return value;
}

void writeAll(int fd, const void* data, size_t len) {
    const auto* p = static_cast<const char*>(data);
    while (len) {
        const auto n = write(fd, p, len);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) _exit(2);
        len -= n;
        p += n;
    }
}

void event(const std::string& name) {
    const std::string line = name + "\n";
    writeAll(5, line.data(), line.size());
}

void endpoint(NET_EHOME_IPADDRESS& target, const std::string& ip, int port) {
    snprintf(target.szIP, sizeof(target.szIP), "%s", ip.c_str());
    target.wPort = static_cast<WORD>(port);
}

template<size_t N> bool matches(const BYTE (&id)[N]) {
    const char* text = reinterpret_cast<const char*>(id);
    return strnlen(text, N) == device.size() && !memcmp(text, device.data(), device.size());
}

BOOL CALLBACK registration(LONG uid, DWORD type, void* output, DWORD outputSize,
                           void* input, DWORD capacity, void*) {
    if (type == ENUM_DEV_OFF) {
        // A fresh process owns the next registration, including fresh media pipes.
        if (uid >= 0 && (uid == online || uid == keyed)) _exit(3);
        return TRUE;
    }
    if (type == ENUM_DEV_DAS_REQ) {
        const std::string reply = "{\"Type\":\"DAS\",\"DasInfo\":{\"Address\":\""+address+
            "\",\"Domain\":\"\",\"ServerID\":\"\",\"Port\":"+std::to_string(cmsPort)+
            ",\"UdpPort\":"+std::to_string(cmsPort)+"}}";
        if (!input || capacity <= reply.size()) return FALSE;
        memcpy(input, reply.c_str(), reply.size()+1);
        return TRUE;
    }
    if (type != ENUM_DEV_AUTH && type != ENUM_DEV_SESSIONKEY && type != ENUM_DEV_ON) return TRUE;
    if (!output || outputSize < sizeof(NET_EHOME_DEV_REG_INFO)) return FALSE;
    auto& info = *static_cast<NET_EHOME_DEV_REG_INFO*>(output);
    if (!matches(info.byDeviceID)) return FALSE;
    if (type == ENUM_DEV_AUTH) {
        if (!input || capacity < deviceKey.size()) return FALSE;
        memset(input, 0, capacity);
        memcpy(input, deviceKey.data(), deviceKey.size());
        return TRUE;
    }
    if (uid < 0 || (active >= 0 && active != uid)) return FALSE;
    if (type == ENUM_DEV_SESSIONKEY) {
        NET_EHOME_DEV_SESSIONKEY key{};
        memcpy(key.sDeviceID, info.byDeviceID, sizeof(key.sDeviceID));
        memcpy(key.sSessionKey, info.bySessionKey, sizeof(key.sSessionKey));
        if (!NET_ECMS_SetDeviceSessionKey(&key)) return FALSE;
        keyed = uid;
    } else {
        if (!input || capacity < sizeof(NET_EHOME_SERVER_INFO)) return FALSE;
        if (capacity >= sizeof(NET_EHOME_SERVER_INFO_V50)) {
            NET_EHOME_SERVER_INFO_V50 server{};
            server.dwSize = sizeof(server);
            server.dwKeepAliveSec = 15;
            server.dwTimeOutCount = 3;
            memcpy(input, &server, sizeof(server));
        } else {
            NET_EHOME_SERVER_INFO server{};
            server.dwSize = sizeof(server);
            server.dwKeepAliveSec = 15;
            server.dwTimeOutCount = 3;
            memcpy(input, &server, sizeof(server));
        }
        online = uid;
    }
    LONG idle = -1;
    if (keyed == uid && online == uid && active.compare_exchange_strong(idle, uid)) event("online");
    return TRUE;
}

void CALLBACK videoData(LONG link, NET_EHOME_PREVIEW_CB_MSG* msg, void*) {
    if (!msg || !msg->pRecvdata || !msg->dwDataLen || link != videoLink) return;
    std::lock_guard<std::mutex> lock(videoOutput);
    writeAll(3, msg->pRecvdata, msg->dwDataLen);
}

BOOL CALLBACK videoConnected(LONG link, NET_EHOME_NEWLINK_CB_MSG* info, void*) {
    if (!info || active < 0 || previewSession < 0 || !matches(info->szDeviceID) ||
        info->iSessionID != previewSession || info->dwChannelNo != static_cast<DWORD>(channel) ||
        info->byStreamType != stream) return FALSE;
    LONG idle = -1;
    if (!videoLink.compare_exchange_strong(idle,link)) return FALSE;
    NET_EHOME_PREVIEW_DATA_CB_PARAM cb{};
    cb.fnPreviewDataCB = videoData;
    if (!NET_ESTREAM_SetPreviewDataCB(link,&cb)) { videoLink = -1; return FALSE; }
    return TRUE;
}

bool preview() {
    NET_EHOME_PREVIEWINFO_IN request{};
    request.iChannel = channel;
    request.dwStreamType = stream;
    endpoint(request.struStreamSever,address,videoPort);
    NET_EHOME_PREVIEWINFO_OUT result{};
    if (!NET_ECMS_StartGetRealStream(active,&request,&result)) return false;
    previewSession = result.lSessionID;
    NET_EHOME_PUSHSTREAM_IN push{};
    push.dwSize = sizeof(push);
    push.lSessionID = result.lSessionID;
    NET_EHOME_PUSHSTREAM_OUT response{};
    response.dwSize = sizeof(response);
    return NET_ECMS_StartPushRealStream(active,&push,&response);
}

BOOL CALLBACK voiceData(LONG link, NET_EHOME_VOICETALK_DATA_CB_INFO* msg, void*) {
    std::lock_guard<std::mutex> lock(audioOutput);
    unsigned gen = generation.load();
    if (!gen || link != voiceLink || !msg || !msg->pData || msg->dwDataLen > 16000) return FALSE;
    uint32_t header[] = {htonl(gen), htonl(msg->dwDataLen)};
    writeAll(4, header,sizeof(header));
    writeAll(4,msg->pData,msg->dwDataLen);
    return TRUE;
}

BOOL CALLBACK voiceConnected(LONG link, NET_EHOME_VOICETALK_NEWLINK_CB_INFO* info, void*) {
    const unsigned gen = generation.load();
    if (!gen || voiceSession < 0 || !info || !matches(info->szDeviceID) ||
        info->lSessionID != voiceSession || info->dwAudioChan != static_cast<DWORD>(voiceChannel)) return FALSE;
    if (info->dwEncodeType != 2) { event("failed "+std::to_string(gen)); return FALSE; }
    LONG idle = -1;
    if (!voiceLink.compare_exchange_strong(idle,link)) return FALSE;
    NET_EHOME_VOICETALK_DATA_CB_PARAM cb{};
    cb.fnVoiceTalkDataCB = voiceData;
    if (!NET_ESTREAM_SetVoiceTalkDataCB(link,&cb)) {
        event("failed "+std::to_string(gen));
        return FALSE;
    }
    event("ready "+std::to_string(gen));
    return TRUE;
}

bool openVoice(unsigned gen) {
    if (active < 0 || generation != 0) return false;
    generation = gen;
    NET_EHOME_VOICE_TALK_IN request{};
    request.dwVoiceChan = voiceChannel;
    request.byEncodingType[0] = ENUM_ENCODING_G711_A;
    request.byAudioSamplingRate = 5;
    endpoint(request.struStreamSever,address,voicePort);
    NET_EHOME_VOICE_TALK_OUT result{};
    if (!NET_ECMS_StartVoiceWithStmServer(active,&request,&result)) return false;
    voiceSession = result.lSessionID;
    NET_EHOME_PUSHVOICE_IN push{};
    push.dwSize = sizeof(push);
    push.lSessionID = result.lSessionID;
    NET_EHOME_PUSHVOICE_OUT response{};
    response.dwSize = sizeof(response);
    return NET_ECMS_StartPushVoiceStream(active,&push,&response);
}

void closeVoice() {
    generation = 0;
    const LONG session = voiceSession.exchange(-1);
    if (session >= 0) NET_ECMS_StopVoiceTalkWithStmServer(active,session);
    const LONG link = voiceLink.exchange(-1);
    if (link >= 0) NET_ESTREAM_StopVoiceTalk(link);
}

bool transmit(const std::string& hex) {
    if (hex.size() != 320 || voiceLink < 0) return false;
    BYTE samples[160];
    auto nibble = [](char c) { return c >= 'a' ? c-'a'+10 : c-'0'; };
    for (size_t i=0; i<sizeof(samples); ++i)
        samples[i] = (nibble(hex[2*i]) << 4) | nibble(hex[2*i+1]);
    NET_EHOME_VOICETALK_DATA packet{};
    packet.pSendBuf = samples;
    packet.dwDataLen = sizeof(samples);
    packet.dwTimeout = 500;
    return NET_ESTREAM_SendVoiceTalkData(voiceLink,&packet) > 0;
}

void run() {
    device = setting("ISUP_DEVICE_ID");
    deviceKey = setting("ISUP_KEY");
    address = setting("ISUP_PUBLIC_IP");
    const auto bind = setting("ISUP_BIND","0.0.0.0");
    in_addr ipv4{};
    if (!inet_pton(AF_INET,address.c_str(),&ipv4) || !inet_pton(AF_INET,bind.c_str(),&ipv4) ||
        device.empty() || device.size() >= MAX_DEVICE_ID_LEN || deviceKey.empty() || deviceKey.size() > 32)
        throw std::runtime_error("device configuration");
    channel = number("ISUP_CHANNEL",1);
    voiceChannel = number("ISUP_VOICE_CHANNEL",channel);
    stream = setting("ISUP_STREAM","main") == "sub" ? 1 : 0;
    cmsPort = number("ISUP_CMS_PORT",7660);
    videoPort = number("ISUP_VIDEO_PORT",7661);
    voicePort = number("ISUP_VOICE_PORT",7662);
    if (auto p=getenv("ISUP_CRYPTO_LIB")) {
        if (!NET_ECMS_SetSDKInitCfg(NET_EHOME_CMS_INIT_CFG_LIBEAY_PATH,p) ||
            !NET_ESTREAM_SetSDKInitCfg(NET_EHOME_ESTREAM_INIT_CFG_LIBEAY_PATH,p)) throw std::runtime_error("crypto library");
    }
    if (auto p=getenv("ISUP_SSL_LIB")) {
        if (!NET_ECMS_SetSDKInitCfg(NET_EHOME_CMS_INIT_CFG_SSLEAY_PATH,p) ||
            !NET_ESTREAM_SetSDKInitCfg(NET_EHOME_ESTREAM_INIT_CFG_SSLEAY_PATH,p)) throw std::runtime_error("SSL library");
    }
    if (!NET_ECMS_Init() || !NET_ESTREAM_Init()) throw std::runtime_error("SDK init");
    if (auto p=getenv("ISUP_COM_PATH")) {
        char path[256]{};
        if (strlen(p)>=sizeof(path)) throw std::runtime_error("component path");
        strcpy(path,p);
        if (!NET_ECMS_SetSDKLocalCfg(COM_PATH,path) || !NET_ESTREAM_SetSDKLocalCfg(COM_PATH,path))
            throw std::runtime_error("component loading");
    }
    NET_EHOME_LISTEN_PREVIEW_CFG video{};
    endpoint(video.struIPAdress,bind,videoPort);
    video.fnNewLinkCB = videoConnected;
    NET_EHOME_LISTEN_VOICETALK_CFG voice{};
    endpoint(voice.struIPAdress,bind,voicePort);
    voice.fnNewLinkCB = voiceConnected;
    NET_EHOME_CMS_LISTEN_PARAM cms{};
    endpoint(cms.struAddress,bind,cmsPort);
    cms.fnCB = registration;
    LONG vl=NET_ESTREAM_StartListenPreview(&video), al=NET_ESTREAM_StartListenVoiceTalk(&voice);
    if (vl < 0 || al < 0) throw std::runtime_error("media listener");
    LONG cl=NET_ECMS_StartListen(&cms);
    if (cl < 0) throw std::runtime_error("registration listener");

    std::string line;
    while (std::getline(std::cin,line)) {
        std::istringstream command(line);
        std::string op, hex;
        unsigned gen;
        command >> op;
        if (op == "video") {
            if (active < 0 || previewSession >= 0 || !preview()) break;
        } else if (command >> gen && gen) {
            if (op == "open" && !openVoice(gen)) event("failed "+std::to_string(gen));
            else if (op == "close" && gen == generation) closeVoice();
            else if (op == "audio" && gen == generation && command >> hex && !transmit(hex))
                event("failed "+std::to_string(gen));
        }
    }
    closeVoice();
    if (previewSession >= 0) NET_ECMS_StopGetRealStream(active,previewSession);
    if (videoLink >= 0) NET_ESTREAM_StopPreview(videoLink);
    NET_ECMS_StopListen(cl);
    NET_ESTREAM_StopListenVoiceTalk(al);
    NET_ESTREAM_StopListenPreview(vl);
    NET_ESTREAM_Fini();
    NET_ECMS_Fini();
}
}

int main() {
    try { run(); }
    catch (const std::exception& e) {
        std::cerr << "ISUP bridge: " << e.what() << "\n";
        return 1;
    }
}
