import * as THREE from "three";

// Placeholder scene proving WebGL works on the device. The real feed arrives in TRI-3.
const canvas = document.querySelector<HTMLCanvasElement>("#stage");
if (!canvas) throw new Error("#stage canvas missing");

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
camera.position.z = 3;
const mesh = new THREE.Mesh(
  new THREE.IcosahedronGeometry(1, 1),
  new THREE.MeshNormalMaterial({ flatShading: true }),
);
scene.add(mesh);

function resize() {
  const { clientWidth: w, clientHeight: h } = canvas as HTMLCanvasElement;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener("resize", resize);
resize();

renderer.setAnimationLoop((t) => {
  mesh.rotation.y = t / 2000;
  renderer.render(scene, camera);
});

document.documentElement.dataset.ready = "true";
