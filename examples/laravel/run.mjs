import {fork, spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {createServer} from 'node:net';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const app = fileURLToPath(new URL('./', import.meta.url));
const root = fileURLToPath(new URL('../../', import.meta.url));
const token = randomBytes(32).toString('hex');
const testing = process.argv.includes('--check');
const children = new Set();
let stopping = false;

async function freePort() {
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = server.address().port;
    await new Promise(resolve => server.close(resolve));
    return port;
}

function shutdown(code) {
    if (stopping) return;
    stopping = true;
    process.exitCode = code;
    for (const child of children) child.kill();
}

function watch(child, name) {
    children.add(child);
    child.on('error', error => {
        console.error(name+' failed: '+error.message);
        shutdown(1);
    });
    child.on('exit', code => {
        children.delete(child);
        if (!stopping) {
            console.error(name+' exited ('+code+')');
            shutdown(1);
        }
    });
    return child;
}

async function run() {
    if (!existsSync(new URL('vendor/autoload.php', import.meta.url)))
        throw new Error('Run composer install --working-dir=examples/laravel first.');
    const gatewayPort = testing ? await freePort() : Number(process.env.PORT || 9080);
    const gatewayOrigin = 'http://127.0.0.1:'+gatewayPort;
    const gateway = watch(fork(new URL('../../server.mjs', import.meta.url), ['--demo'], {
        cwd:root, env:{...process.env, PORT:String(gatewayPort), GATEWAY_TOKEN:token},
        stdio:['ignore','inherit','inherit','ipc']
    }), 'Gateway');
    await Promise.race([
        once(gateway,'message'),
        once(gateway,'exit').then(() => {throw new Error('Gateway could not listen');})
    ]);

    const port = testing ? await freePort() : Number(process.env.LARAVEL_DEMO_PORT || 8080);
    const address = '127.0.0.1:'+port;
    const origin = 'http://'+address;
    const env = {...process.env};
    for (const key of Object.keys(env)) {
        if (key.startsWith('CAMERA_GATEWAY_')) delete env[key];
    }
    Object.assign(env, {
        APP_ENV:'local', APP_DEBUG:'false', APP_KEY:'base64:'+randomBytes(32).toString('base64'),
        LOG_CHANNEL:'stderr', LARAVEL_DEMO_PORT:String(port),
        CAMERA_GATEWAY_URL:gatewayOrigin, CAMERA_GATEWAY_DEVICE:'front', CAMERA_GATEWAY_TOKEN:token,
    });
    watch(spawn(process.env.PHP_BINARY || 'php', ['-S',address,'-t','public','public/index.php'], {
        cwd:app, env, stdio:['ignore','inherit','inherit'], windowsHide:true
    }), 'Laravel');
    for (let i=0;i<80 && !stopping;i++) {
        const response = await fetch(origin+'/camera/101/frame',{signal:AbortSignal.timeout(2000)}).catch(() => null);
        if (response?.ok) {
            await response.arrayBuffer();
            console.log('Laravel 联调页 '+origin);
            if (testing) {
                const {check} = await import('./check.mjs');
                await check(origin,gatewayOrigin);
                shutdown(0);
            }
            return;
        }
        await response?.body?.cancel();
        await delay(150);
    }
    throw new Error('Laravel did not receive a gateway frame. Check PHP, FFmpeg and the server output.');
}

process.once('SIGINT',() => shutdown(0));
process.once('SIGTERM',() => shutdown(0));
run().catch(error => {console.error(error.message); shutdown(1);});
