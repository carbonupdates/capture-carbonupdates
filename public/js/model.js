// One small 3D viewer for splats (.ply/.spz) used by the place page and the review page.
import * as THREE from '/vendor/three/three.module.js';
import { OrbitControls } from '/vendor/three/addons/controls/OrbitControls.js';
import { SparkRenderer, SplatMesh, SplatFileType } from '/vendor/spark/spark.module.js';
export function openModel(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5)); renderer.setClearColor(0x0f2a1d);
  const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(50, 1, 0.01, 5000), ctl = new OrbitControls(cam, canvas);
  ctl.enableDamping = true; scene.add(new SparkRenderer({ renderer }));
  let mesh = null, on = true, n = 0, framed = false;
  const fit = () => { const w = canvas.clientWidth, h = canvas.clientHeight; if (w && h && (canvas.width !== Math.floor(w * renderer.getPixelRatio()) || canvas.height !== Math.floor(h * renderer.getPixelRatio()))) { renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); } };
  const loop = () => { if (!on) return; requestAnimationFrame(loop); fit(); ctl.update(); renderer.render(scene, cam); };
  loop();
  return {
    /** stats.up tells which way is up: 'z' (scans) or '-y' (photo reconstructions). */
    async load(url, type, stats = {}) {
      const mine = ++n, m = new SplatMesh({ url, fileType: type === 'spz' ? SplatFileType.SPZ : SplatFileType.PLY });
      await m.initialized;
      if (mine !== n || !on) { m.dispose(); return; }
      if (stats.up === 'z') m.rotation.x = -Math.PI / 2; else m.rotation.x = Math.PI;
      if (mesh) { scene.remove(mesh); mesh.dispose(); }
      mesh = m; scene.add(m); m.updateMatrixWorld(true);
      if (!framed) { // keep the same viewpoint when the date changes
        const c = new THREE.Vector3(...(stats.centre || [0, 0, 0])).applyMatrix4(m.matrixWorld), r = stats.radius || 3;
        ctl.target.copy(c); cam.position.copy(c).add(new THREE.Vector3(r * 1.1, r * 0.8, r * 1.5)); cam.near = r / 500; cam.far = r * 200; cam.updateProjectionMatrix(); framed = true;
      }
    },
    stop() { on = false; if (mesh) mesh.dispose(); ctl.dispose(); renderer.dispose(); },
  };
}
