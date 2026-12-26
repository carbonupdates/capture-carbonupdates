"""Collects approved work from capture.carbonupdates.com, builds the 3D, sends it back.

    CAPTURE_URL=https://capture.carbonupdates.com PROCESSOR_KEY=... python capture_processor.py

It only makes outgoing requests, so it runs on Kaggle, a rented GPU or an office PC without opening any port.
  pointcloud, frames : any computer
  splat              : NVIDIA GPU with torch + gsplat (left out automatically when there is none)
"""
import argparse, math, os, shutil, socket, sys, tempfile, threading, time
from pathlib import Path
import cv2, numpy as np, requests

SH_C0 = 0.28209479177387814


class BadInput(Exception):
    """The recording itself is the problem: trying again cannot help. The text is shown to the sender."""


# ── Talking to Capture ───────────────────────────────────────────────────────
class Api:
    def __init__(self, url, key, worker):
        self.url, self.worker, self.s = url.rstrip('/'), worker, requests.Session()
        self.s.headers['Authorization'] = f'Bearer {key}'

    def _do(self, method, path, tries=5, **kw):
        for n in range(tries):
            try:
                r = self.s.request(method, f'{self.url}/api/jobs/{path}', timeout=300, **kw)
                if r.status_code < 500 and r.status_code != 429:
                    if not r.ok:
                        raise RuntimeError(r.json().get('error', r.status_code) if 'json' in r.headers.get('content-type', '') else r.status_code)
                    return r
            except requests.RequestException:
                pass
            time.sleep(2 ** n)
        raise RuntimeError(f'Capture did not answer ({path}).')

    def claim(self, recipes):
        return self._do('POST', 'claim', json={'recipes': recipes, 'worker': self.worker}).json()['job']

    def step(self, job, text):
        print(f"  {text}", flush=True)
        self._do('POST', f"{job['id']}/step", json={'step': text})

    def fetch(self, job, f, folder):
        p = Path(folder) / f"{f['id']}.{f['name'].rsplit('.', 1)[-1].lower()}"  # our id, never the sender's file name
        for n in range(4):
            try:
                with self._do('GET', f"{job['id']}/file/{f['id']}", stream=True) as r, open(p, 'wb') as o:
                    shutil.copyfileobj(r.raw, o, 1 << 20)
                if p.stat().st_size == f['size']:
                    return p
            except (requests.RequestException, OSError):
                time.sleep(2 ** n)
        raise RuntimeError('A file could not be downloaded completely.')

    def send_model(self, job, path, stats):
        size = self._do('POST', f"{job['id']}/output", json={'ext': path.suffix[1:]}).json()['partSize']
        parts = []
        with open(path, 'rb') as f:
            while piece := f.read(size):
                parts.append(self._do('PUT', f"{job['id']}/part?n={len(parts) + 1}", data=piece).json())
        self._do('POST', f"{job['id']}/done", json={'parts': parts, 'stats': stats})


# ── Splat files ──────────────────────────────────────────────────────────────
def write_splat(path, xyz, rgb, scale, quat=None, opacity=None, sh_rest=None):
    """xyz (n,3); rgb 0..1 (n,3); scale in units (n,3) or (n,); opacity 0..1; quat wxyz; sh_rest (n,k*3), channel-major."""
    n = len(xyz)
    cols = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2']
    data = [xyz, (rgb - 0.5) / SH_C0]
    if sh_rest is not None:
        cols += [f'f_rest_{i}' for i in range(sh_rest.shape[1])]
        data.append(sh_rest)
    op = np.clip(np.full(n, 0.95) if opacity is None else opacity, 1e-4, 1 - 1e-4)
    s = np.repeat(np.asarray(scale).reshape(n, -1), 3 if np.ndim(scale) == 1 else 1, axis=1)
    q = np.tile([1.0, 0, 0, 0], (n, 1)) if quat is None else quat
    cols += ['opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3']
    data += [np.log(op / (1 - op))[:, None], np.log(np.maximum(s, 1e-7)), q]
    head = 'ply\nformat binary_little_endian 1.0\nelement vertex %d\n%send_header\n' % (n, ''.join(f'property float {c}\n' for c in cols))
    with open(path, 'wb') as f:
        f.write(head.encode())
        f.write(np.concatenate(data, 1).astype('<f4').tobytes())


def frame_of(xyz):
    lo, hi = np.percentile(xyz, [5, 95], axis=0)
    return [float(v) for v in np.median(xyz, 0)], float(max(np.linalg.norm(hi - lo) / 2, 1e-3))


# ── LiDAR ────────────────────────────────────────────────────────────────────
def read_scan(p):
    """→ xyz (float64), rgb 0..1 or None"""
    ext = p.suffix.lower()
    if ext in ('.las', '.laz'):
        import laspy
        with laspy.open(p) as f:
            skip = max(1, math.ceil(f.header.point_count / 20_000_000))
            xs, cs, has = [], [], 'red' in f.header.point_format.dimension_names
            for c in f.chunk_iterator(4_000_000):
                c = c[::skip]
                xs.append(np.stack([np.asarray(c.x), np.asarray(c.y), np.asarray(c.z)], 1))
                cs.append(np.stack([c.red, c.green, c.blue], 1).astype('f4') if has else np.asarray(c.intensity, 'f4')[:, None])
        xyz, col = np.concatenate(xs), np.concatenate(cs)
        if has and col.max() > 0:
            return xyz, col / (65535.0 if col.max() > 255 else 255.0)
        return xyz, None
    if ext == '.ply':
        from plyfile import PlyData
        v = PlyData.read(str(p))['vertex']
        names = v.data.dtype.names
        xyz = np.stack([v[k] for k in 'xyz'], 1).astype('f8')
        if 'f_dc_0' in names:
            return xyz, np.clip(np.stack([v[f'f_dc_{i}'] for i in range(3)], 1) * SH_C0 + 0.5, 0, 1)
        return xyz, (np.stack([v[k] for k in ('red', 'green', 'blue')], 1).astype('f4') / 255 if 'red' in names else None)
    if ext in ('.xyz', '.pts'):
        rows = []
        with open(p, errors='ignore') as f:
            for line in f:
                try:
                    r = [float(x) for x in line.replace(',', ' ').split()]
                except ValueError:
                    continue
                if len(r) >= 3:
                    rows.append((r + [np.nan] * 7)[:7])
        a = np.array(rows, 'f8').reshape(-1, 7)
        rgb = a[:, 4:7] if len(a) and np.isfinite(a[:, 6]).all() else a[:, 3:6]
        return a[:, :3], (rgb / 255 if len(a) and np.isfinite(rgb).all() and rgb.min() >= 0 and rgb.max() <= 255 else None)
    if ext == '.e57':
        import pye57
        d = pye57.E57(str(p)).read_scan(0, ignore_missing_fields=True, colors=True)
        xyz = np.stack([d['cartesianX'], d['cartesianY'], d['cartesianZ']], 1)
        return xyz, (np.stack([d['colorRed'], d['colorGreen'], d['colorBlue']], 1) / 255 if 'colorRed' in d else None)
    raise BadInput('This scan format can’t be read. Send .las, .laz or .ply.')


def height_colours(z):
    t = np.clip((z - np.percentile(z, 1)) / max(np.ptp(np.percentile(z, [1, 99])), 1e-6), 0, 1)[:, None]
    ramp = np.array([[.10, .30, .25], [.25, .52, .32], [.72, .72, .40], [.86, .62, .35], [.97, .96, .92]])
    i = np.minimum((t[:, 0] * 4).astype(int), 3)
    return ramp[i] + (ramp[i + 1] - ramp[i]) * (t * 4 - i[:, None])


def pointcloud(api, job, work, limit=1_200_000):
    xs, cs = [], []
    for f in job['files']:
        api.step(job, 'reading the scan')
        p = api.fetch(job, f, work)
        try:
            x, c = read_scan(p)
        except (BadInput, ImportError):
            raise
        except Exception as e:
            raise BadInput(f"{f['name']} could not be read as a scan. Export it again as .las or .laz.") from e
        ok = np.isfinite(x).all(1)
        x = x[ok]
        c = height_colours(x[:, 2]) if c is None and len(x) else c[ok] if c is not None else None
        xs.append(x); cs.append(c)
    xyz = np.concatenate(xs)
    if len(xyz) < 100:
        raise BadInput('The scan holds almost no points.')
    rgb, total = np.concatenate([c for c in cs if c is not None]), len(xyz)
    origin = np.floor(np.median(xyz, 0))
    xyz = xyz - origin
    api.step(job, 'building 3D from the scan')
    lo, hi = np.percentile(xyz, [0.2, 99.8], axis=0)
    span = np.maximum(hi - lo, 1e-3)
    keep = ((xyz > lo - span * .25) & (xyz < hi + span * .25)).all(1)  # stray echoes far from everything
    xyz, rgb = xyz[keep], rgb[keep]
    cell = float((np.sort(span)[1:].prod() / limit) ** 0.5) / 2
    while True:  # even out the points until the file is small enough for a phone
        k = np.floor((xyz - xyz.min(0)) / cell).astype(np.int64)
        d = k.max(0) + 1
        _, first = np.unique(k[:, 0] * d[1] * d[2] + k[:, 1] * d[2] + k[:, 2], return_index=True)
        if len(first) <= limit:
            break
        cell *= 1.25
    xyz, rgb = xyz[first], rgb[first]
    out = work / 'scan.ply'
    spacing = max(cell, float((np.sort(span)[1:].prod() / len(xyz)) ** 0.5))
    write_splat(out, xyz, rgb, np.full(len(xyz), spacing * 0.6))
    centre, radius = frame_of(xyz)
    api.step(job, 'sending the 3D scan')
    api.send_model(job, out, {'up': 'z', 'centre': centre, 'radius': radius, 'points': int(len(xyz)), 'pointsInScan': int(total), 'origin': [float(v) for v in origin], 'metres': True})


# ── Fixed camera clips → stills ──────────────────────────────────────────────
def frames(api, job, work, most=48):
    sent = 0
    for f in job['files']:
        api.step(job, 'taking stills from the clip')
        cap = cv2.VideoCapture(str(api.fetch(job, f, work)))
        n, fps = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)), cap.get(cv2.CAP_PROP_FPS) or 25
        if n < 1:
            raise BadInput(f"{f['name']} could not be opened as a video.")
        count = int(np.clip(n / fps / 5, 2, most))  # one every 5 seconds, 48 at most
        for i in np.unique(np.linspace(0, n - 1, count).astype(int)):
            cap.set(cv2.CAP_PROP_POS_FRAMES, int(i))
            ok, im = cap.read()
            if not ok:
                continue
            im = shrink(im, 1920)
            at = int((f.get('taken_at') or time.time() * 1000) + i / fps * 1000)
            api._do('POST', f"{job['id']}/frame", data=cv2.imencode('.jpg', im, [cv2.IMWRITE_JPEG_QUALITY, 85])[1].tobytes(), headers={'Content-Type': 'image/jpeg', 'X-Captured-At': str(at)})
            sent += 1
        cap.release()
    if not sent:
        raise BadInput('No picture could be taken from the clip.')
    api._do('POST', f"{job['id']}/done", json={'stats': {'stills': sent}})


# ── Phone and drone → 3D scene ───────────────────────────────────────────────
def shrink(im, side):
    k = side / max(im.shape[:2])
    return cv2.resize(im, None, fx=k, fy=k, interpolation=cv2.INTER_AREA) if k < 1 else im


def sharpness(im):
    return cv2.Laplacian(cv2.cvtColor(shrink(im, 640), cv2.COLOR_BGR2GRAY), cv2.CV_64F).var()


def put(folder):
    folder.mkdir(exist_ok=True)
    return folder


def pictures(api, job, work, side, target):
    """Sharpest frame of each short stretch of video, plus the photos, one folder per camera. Returns a folder and whether order means anything."""
    img = work / 'images'; img.mkdir()
    vids = [f for f in job['files'] if f['kind'] == 'video']
    photos = [f for f in job['files'] if f['kind'] == 'image']
    if len(photos) > 400:
        photos = [photos[int(i)] for i in np.linspace(0, len(photos) - 1, 400)]
    n = 0
    for vi, f in enumerate(vids):
        api.step(job, f'choosing sharp frames ({vi + 1} of {len(vids)} videos)')
        p = api.fetch(job, f, work); cap = cv2.VideoCapture(str(p))
        total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)); want = max(30, target // len(vids))
        win = max(1, total // want); best = (-1, None); i = 0
        while cap.grab():
            if i % max(1, win // 6) == 0:
                ok, im = cap.retrieve()
                if ok and (s := sharpness(im)) > best[0]:
                    best = (s, shrink(im, side))
            i += 1
            if i % win == 0 and best[1] is not None:
                cv2.imwrite(str(put(img / f'v{vi:02d}') / f'{n:05d}.jpg'), best[1], [cv2.IMWRITE_JPEG_QUALITY, 95]); n += 1; best = (-1, None)
        cap.release(); p.unlink()
    for pi, f in enumerate(photos):
        if pi % 20 == 0:
            api.step(job, f'getting photos ({pi} of {len(photos)})')
        p = api.fetch(job, f, work); im = cv2.imread(str(p)); p.unlink()
        if im is None:
            continue  # formats OpenCV cannot open (some HEIC/RAW)
        im = shrink(im, side)
        cv2.imwrite(str(put(img / f"{f['source']}_{im.shape[1]}x{im.shape[0]}") / f'{pi:05d}.jpg'), im, [cv2.IMWRITE_JPEG_QUALITY, 95]); n += 1
    if n < 15:
        raise BadInput('There were too few usable pictures. Film for 30 to 60 seconds, walking slowly around the subject.')
    return img, bool(vids) and not photos


def solve_cameras(api, job, work, img, in_order):
    import pycolmap
    count = len(list(img.rglob('*.jpg')))
    db, sp = work / 'db.db', work / 'sparse'; sp.mkdir()
    api.step(job, f'finding matching points in {count} pictures')
    o = pycolmap.FeatureExtractionOptions(); o.max_image_size = 1600
    # One lens per folder: far faster and steadier than guessing a new lens for every picture.
    pycolmap.extract_features(db, img, camera_mode=pycolmap.CameraMode.PER_FOLDER, extraction_options=o)
    if in_order and count > 60:
        s = pycolmap.SequentialPairingOptions(); s.overlap = 15; s.quadratic_overlap = True
        pycolmap.match_sequential(db, pairing_options=s)
    else:
        pycolmap.match_exhaustive(db)
    api.step(job, 'working out where each picture was taken')
    recs = pycolmap.incremental_mapping(db, img, sp)
    if not recs:
        raise BadInput('The pictures could not be joined into 3D. Film slowly, keep the subject in view, and avoid plain walls, water and grass.')
    rec = max(recs.values(), key=lambda r: r.num_reg_images())
    got = rec.num_reg_images()
    if got < 12 or got < count * 0.35:
        raise BadInput(f'Only {got} of {count} pictures fit together. Film one slow, unbroken loop around the subject, without turning on the spot.')
    api.step(job, f'{got} of {count} pictures placed')
    flat = work / 'flat'
    best = put(work / 'best'); rec.write(str(best))
    pycolmap.undistort_images(flat, best, img)
    return pycolmap.Reconstruction(str(flat / 'sparse')), flat / 'images', got, count


def scene_arrays(rec):
    """Cameras and points, turned so that "down" is +y (the viewer flips it) and centred on the subject."""
    ims = [i for i in rec.images.values() if i.has_pose]
    w2c = np.tile(np.eye(4), (len(ims), 1, 1))
    for k, i in enumerate(ims):
        w2c[k, :3] = i.cam_from_world().matrix() if callable(i.cam_from_world) else i.cam_from_world.matrix()
    pts = [p for p in rec.points3D.values() if p.error < 2 and p.track.length() >= 3]
    xyz, rgb = np.array([p.xyz for p in pts]), np.array([p.color for p in pts]) / 255.0
    down = w2c[:, 1, :3].mean(0); down /= np.linalg.norm(down)
    v, c = np.cross(down, [0, 1, 0]), down[1]
    K = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    R = np.eye(3) + K + K @ K / (1 + c) if c > -0.999 else np.diag([1.0, -1, -1])
    mid = np.median(xyz, 0)
    cams = -np.einsum('nji,nj->ni', w2c[:, :3, :3], w2c[:, :3, 3])
    unit = max(float(np.median(np.linalg.norm(cams - mid, axis=1))), 1e-6) / 3  # cameras sit about 3 units away
    T = np.eye(4); T[:3, :3] = R / unit; T[:3, 3] = -(R @ mid) / unit
    xyz = (xyz - mid) @ R.T / unit
    c2w = np.linalg.inv(w2c); c2w = T @ c2w; c2w[:, :3, :3] *= unit
    return ims, np.linalg.inv(c2w), xyz, rgb


def spacing_of(xyz):
    from cv2 import flann_Index
    d = flann_Index(xyz.astype('f4'), {'algorithm': 1, 'trees': 4}).knnSearch(xyz.astype('f4'), 4, params={})[1]
    return np.sqrt(np.maximum(d[:, 1:].mean(1), 1e-12))


def train(api, job, rec, folder, ims, w2c, xyz, rgb, steps, cap):
    import torch, torch.nn.functional as F
    from gsplat import rasterization
    from gsplat.strategy import MCMCStrategy
    dev = 'cuda'; torch.manual_seed(1)
    ten = lambda a: torch.tensor(np.asarray(a), dtype=torch.float32, device=dev)
    pics = [torch.from_numpy(cv2.cvtColor(cv2.imread(str(folder / i.name)), cv2.COLOR_BGR2RGB)) for i in ims]
    Ks = torch.stack([ten(rec.cameras[i.camera_id].calibration_matrix()) for i in ims]); view = ten(w2c)
    n = len(xyz); deg = 1; extra = (deg + 1) ** 2 - 1
    par = torch.nn.ParameterDict({
        'means': ten(xyz), 'scales': ten(np.log(spacing_of(xyz)))[:, None].repeat(1, 3), 'quats': F.normalize(torch.randn(n, 4, device=dev), dim=-1),
        'opacities': torch.logit(torch.full((n,), 0.5, device=dev)), 'sh0': ten((rgb - 0.5) / SH_C0)[:, None], 'shN': torch.zeros(n, extra, 3, device=dev)})
    lr = {'means': 1.6e-4 * 3, 'scales': 5e-3, 'quats': 1e-3, 'opacities': 5e-2, 'sh0': 2.5e-3, 'shN': 2.5e-3 / 20}
    opt = {k: torch.optim.Adam([{'params': par[k], 'lr': lr[k], 'name': k}], eps=1e-15) for k in lr}
    decay = torch.optim.lr_scheduler.ExponentialLR(opt['means'], 0.01 ** (1 / steps))
    strat = MCMCStrategy(cap_max=cap, refine_start_iter=500, refine_stop_iter=int(steps * 0.85)); strat.check_sanity(par, opt); state = strat.initialize_state()
    g = torch.exp(-(torch.arange(11, device=dev) - 5.0) ** 2 / 4.5); g = (g / g.sum())[:, None] @ (g / g.sum())[None]; g = g.expand(3, 1, 11, 11)
    blur = lambda x: F.conv2d(x, g, padding=5, groups=3)

    def ssim(a, b):
        ma, mb = blur(a), blur(b); va, vb, ab = blur(a * a) - ma ** 2, blur(b * b) - mb ** 2, blur(a * b) - ma * mb
        return (((2 * ma * mb + 1e-4) * (2 * ab + 9e-4)) / ((ma ** 2 + mb ** 2 + 1e-4) * (va + vb + 9e-4))).mean()

    psnr = []
    for s in range(steps):
        k = int(torch.randint(len(pics), (1,))); real = pics[k].to(dev).float() / 255; h, w = real.shape[:2]
        out, _, info = rasterization(par['means'], par['quats'], par['scales'].exp(), par['opacities'].sigmoid(), torch.cat([par['sh0'], par['shN']], 1),
                                     view[k:k + 1], Ks[k:k + 1], w, h, sh_degree=min(s // 1000, deg), packed=True)
        strat.step_pre_backward(par, opt, state, s, info)
        a, b = out.permute(0, 3, 1, 2), real.permute(2, 0, 1)[None]
        loss = 0.8 * (a - b).abs().mean() + 0.2 * (1 - ssim(a, b)) + 0.01 * par['opacities'].sigmoid().mean() + 0.01 * par['scales'].exp().mean()
        loss.backward()
        for o in opt.values():
            o.step(); o.zero_grad(set_to_none=True)
        decay.step(); strat.step_post_backward(par, opt, state, s, info, lr=decay.get_last_lr()[0])
        if s >= steps - 100:
            psnr.append(float(-10 * torch.log10(((a.clamp(0, 1) - b) ** 2).mean())))
        if s % 500 == 0:
            api.step(job, f'building the 3D scene ({100 * s // steps}%)')
    P = {k: v.detach().cpu().numpy() for k, v in par.items()}
    op = 1 / (1 + np.exp(-P['opacities'])); keep = (op > 0.01) & np.isfinite(P['means']).all(1)
    q = P['quats'][keep]; q /= np.linalg.norm(q, axis=1, keepdims=True)
    return dict(xyz=P['means'][keep], rgb=P['sh0'][keep, 0] * SH_C0 + 0.5, scale=np.exp(P['scales'][keep]), quat=q, opacity=op[keep], sh_rest=P['shN'][keep].transpose(0, 2, 1).reshape(keep.sum(), -1)), float(np.mean(psnr))


def splat(api, job, work, args):
    img, in_order = pictures(api, job, work, args.side, args.pictures)
    rec, folder, got, count = solve_cameras(api, job, work, img, in_order)
    ims, w2c, xyz, rgb = scene_arrays(rec)
    if len(xyz) < 300:
        raise BadInput('Too little detail was found to build 3D. Film something with visible texture, in good light.')
    stats = {'up': '-y', 'pictures': got, 'picturesSent': count}
    if args.points_only:
        model = dict(xyz=xyz, rgb=rgb, scale=np.minimum(spacing_of(xyz), 0.05) * 0.5)
    else:
        model, quality = train(api, job, rec, folder, ims, w2c, xyz, rgb, args.steps, args.cap)
        stats['psnr'] = round(quality, 1)
    out = work / 'scene.ply'; write_splat(out, **model)
    stats['centre'], stats['radius'] = [0.0, 0.0, 0.0], float(min(frame_of(xyz)[1], 3.0)); stats['splats'] = int(len(model['xyz']))
    api.step(job, 'sending the 3D scene'); api.send_model(job, out, stats)


# ── Main loop ────────────────────────────────────────────────────────────────
def gpu():
    try:
        import torch, gsplat  # noqa: F401
        return torch.cuda.is_available()
    except ImportError:
        return False


def main():
    a = argparse.ArgumentParser()
    a.add_argument('--once', action='store_true', help='stop when there is no work left')
    a.add_argument('--recipes', help='comma separated: splat,pointcloud,frames (default: what this machine can do)')
    a.add_argument('--steps', type=int, default=7000); a.add_argument('--cap', type=int, default=700_000, help='most splats per scene')
    a.add_argument('--side', type=int, default=1600, help='longest picture side in pixels'); a.add_argument('--pictures', type=int, default=160, help='pictures taken from video')
    a.add_argument('--points-only', action='store_true', help='no GPU: send only the sparse points (for testing)')
    a.add_argument('--every', type=int, default=60, help='seconds between looks for new work')
    args = a.parse_args()
    url, key = os.environ.get('CAPTURE_URL'), os.environ.get('PROCESSOR_KEY')
    if not url or not key:
        sys.exit('Set CAPTURE_URL and PROCESSOR_KEY first.')
    can = args.recipes.split(',') if args.recipes else ['pointcloud', 'frames'] + (['splat'] if gpu() or args.points_only else [])
    if 'splat' in can and not args.points_only and not gpu():
        sys.exit('Building 3D scenes needs an NVIDIA GPU with torch and gsplat installed.')
    api = Api(url, key, socket.gethostname())
    print('Ready. This machine can do:', ', '.join(can), flush=True)
    while True:
        try:
            job = api.claim(can)
        except RuntimeError as e:
            print(e, flush=True)
            if args.once:
                sys.exit(1)
            time.sleep(args.every); continue
        if not job:
            if args.once:
                return print('No work left.')
            time.sleep(args.every); continue
        print(f"Job {job['id'][:8]}: {job['recipe']}, {len(job['files'])} file(s)", flush=True)
        work = Path(tempfile.mkdtemp(prefix='capture-')); stop = threading.Event()

        def beat():  # long steps keep the job ours
            while not stop.wait(300):
                try:
                    api.step(job, 'still working')
                except RuntimeError:
                    pass
        threading.Thread(target=beat, daemon=True).start()
        try:
            {'pointcloud': lambda: pointcloud(api, job, work), 'frames': lambda: frames(api, job, work), 'splat': lambda: splat(api, job, work, args)}[job['recipe']]()
            print('  done', flush=True)
        except Exception as e:
            final = isinstance(e, BadInput); print(f'  failed: {type(e).__name__}: {e}', flush=True)
            try:
                api._do('POST', f"{job['id']}/fail", json={'error': str(e) if final else 'Processing stopped because of a technical problem on our side.', 'final': final})
            except RuntimeError as x:
                print(f'  {x}', flush=True)
        finally:
            stop.set(); shutil.rmtree(work, ignore_errors=True)


if __name__ == '__main__':
    main()
