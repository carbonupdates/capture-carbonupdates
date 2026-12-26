"""Sends one still a minute from a fixed camera to Capture. Runs on any computer beside the camera (needs ffmpeg).

    CAPTURE_KEY=cap_... CAMERA_URL=rtsp://user:password@192.168.1.20/stream python camera_push.py

The camera's address and password stay on this computer; only stills are sent.
"""
import os, subprocess, time, urllib.error, urllib.request
SITE = os.environ.get('CAPTURE_URL', 'https://capture.carbonupdates.com').rstrip('/')
KEY, CAM = os.environ['CAPTURE_KEY'], os.environ['CAMERA_URL']
GAP = max(60, int(os.environ.get('EVERY_SECONDS', '300')))
while True:
    start = time.time()
    try:
        cmd = ['ffmpeg', '-v', 'error'] + (['-rtsp_transport', 'tcp'] if CAM.startswith('rtsp') else []) + ['-i', CAM, '-frames:v', '1', '-q:v', '4', '-f', 'mjpeg', '-']
        still = subprocess.run(cmd, capture_output=True, timeout=45, check=True).stdout
        req = urllib.request.Request(f'{SITE}/api/feed/frame', data=still, method='POST', headers={
            'Authorization': f'Bearer {KEY}', 'Content-Type': 'image/jpeg', 'X-Captured-At': str(int(start * 1000)), 'User-Agent': 'capture-camera/1'})
        urllib.request.urlopen(req, timeout=45).read()
        print(time.strftime('%H:%M'), 'sent', len(still) // 1024, 'KB', flush=True)
    except urllib.error.HTTPError as e:
        print(time.strftime('%H:%M'), 'not accepted:', e.read().decode()[:200], flush=True)
    except (subprocess.SubprocessError, OSError) as e:
        print(time.strftime('%H:%M'), 'no still this time:', type(e).__name__, flush=True)  # never print CAM: it holds the password
    time.sleep(max(1, GAP - (time.time() - start)))
