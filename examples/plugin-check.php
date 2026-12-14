<?php

declare(strict_types=1);

use BenWhan\Camera\Cameras;
use GuzzleHttp\Client;

if ($argc !== 2 || !is_file($argv[1])) {
    fwrite(STDERR, "Usage: php examples/plugin-check.php /path/to/vendor/autoload.php\n");
    exit(2);
}
require $argv[1];

$origin = rtrim(getenv('GATEWAY_URL') ?: 'http://127.0.0.1:9080', '/');
$device = getenv('CAMERA_NAME') ?: 'front';
$channel = (int) (getenv('ISUP_CHANNEL') ?: 1);
$sub = getenv('ISUP_STREAM') === 'sub';
$base = $origin.'/cameras/'.rawurlencode($device);
$camera = (new Cameras(['selected' => ['gateway' => [
    'preview' => $base.'/{stream}/playback',
    'snapshot' => $base.'/{stream}/frame',
    'talk_open' => $base.'/{channel}/talk',
    'talk_close' => $base.'/{channel}/talk/close',
    'token' => getenv('GATEWAY_TOKEN'),
]]], new Client()))->device('selected');

$camera->preview($channel, $sub);
$image = $camera->snapshot($channel, $sub);
$session = $camera->openTalk($channel);
try {
    echo 'Preview URL accepted, JPEG received ('.strlen($image)." bytes), talk session opened.\n";
} finally {
    $camera->closeTalk($session['session_id'], $channel);
}
echo "Talk session closed.\n";
