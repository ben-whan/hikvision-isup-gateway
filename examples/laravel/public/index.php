<?php

declare(strict_types=1);

use BenWhan\Camera\Cameras;
use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Route;

// The demo is intended only for the loopback PHP server started by the launcher.
$host = '127.0.0.1:'.getenv('LARAVEL_DEMO_PORT');
if (PHP_SAPI !== 'cli-server' || ($_SERVER['REMOTE_ADDR'] ?? '') !== '127.0.0.1'
    || ($_SERVER['HTTP_HOST'] ?? '') !== $host
    || (isset($_SERVER['HTTP_ORIGIN']) && $_SERVER['HTTP_ORIGIN'] !== 'http://'.$host)) {
    http_response_code(403);
    exit;
}

require dirname(__DIR__).'/vendor/autoload.php';

$app = Application::configure(basePath: dirname(__DIR__))
    ->withExceptions(function (Exceptions $exceptions) {
        $exceptions->shouldRenderJsonWhen(fn () => true);
        $exceptions->render(function (RuntimeException $error, Request $request) {
            if ($request->is('camera/*') && !$error instanceof \Symfony\Component\HttpKernel\Exception\HttpExceptionInterface) {
                return response()->json(['error' => 'Gateway unavailable or channel busy'], 502);
            }
        });
    })
    ->withRouting(using: function () {
        $web = dirname(__DIR__, 3).'/web';
        Route::get('/', fn () => response()->file($web.'/index.html'));
        foreach (['demo.mjs', 'intercom.mjs', 'pcm-capture.js'] as $asset) {
            Route::get('/'.$asset, fn () => response()->file($web.'/'.$asset, ['Content-Type' => 'text/javascript']));
        }
        Route::get('/ui/config', fn () => [
            'demo' => true, 'laravel' => true, 'base' => '/camera/', 'channel' => 1, 'stream' => '101',
        ]);

        Route::get('/camera/101/playback', fn (Cameras $cameras) => [
            'playback_url' => $cameras->device('front')->preview(),
        ]);
        Route::get('/camera/101/frame', fn (Cameras $cameras) => response(
            $cameras->device('front')->snapshot(), 200, ['Content-Type' => 'image/jpeg', 'Cache-Control' => 'no-store']
        ));
        Route::post('/camera/1/talk', function (Request $request, Cameras $cameras) {
            abort_unless($request->header('X-Local-Demo') === '1', 403);
            return response()->json($cameras->device('front')->openTalk(), 201);
        });
        Route::post('/camera/1/talk/close', function (Request $request, Cameras $cameras) {
            abort_unless($request->header('X-Local-Demo') === '1', 403);
            $id = $request->input('session_id');
            abort_unless(is_string($id) && preg_match('/^[a-f0-9]{40}$/D', $id), 422);
            $cameras->device('front')->closeTalk($id);
            return response()->noContent();
        });
    })->create();

header('Cache-Control: no-store');
header('Referrer-Policy: no-referrer');
header('X-Frame-Options: DENY');
$app->handleRequest(Request::capture());
