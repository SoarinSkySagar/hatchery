import { useEffect, useRef } from 'react';
import * as THREE from 'three';

/**
 * The hatchery floor from above: a grid of circular tanks. The cursor sends
 * ripples across the water and small faceted "agents" drift toward it.
 * Reduced motion renders one still frame with no pointer tracking.
 */

const COLS = 21;
const ROWS = 15;
const SPACING = 2.25;

const INK = new THREE.Color('#0f2233');
const WATER_BASE = new THREE.Color('#c9f6f1');
const WATER_HOT = new THREE.Color('#ffffff');
const TAG = new THREE.Color('#ff9a2e');

interface Ripple {
  x: number;
  z: number;
  t0: number;
  amp: number;
}

function reducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export default function TankField({ className }: { className?: string }) {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    } catch {
      return; // no WebGL: the aqua field stays as a plain surface
    }

    const still = reducedMotion();
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, coarse ? 1.5 : 1.75));
    renderer.setClearColor(0x000000, 0);
    host.appendChild(renderer.domElement);
    renderer.domElement.setAttribute('aria-hidden', 'true');
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 200);
    const lookAt = new THREE.Vector3(0, 0, 0);

    scene.add(new THREE.AmbientLight(0xffffff, 1.05));
    const sun = new THREE.DirectionalLight(0xffffff, 2.1);
    sun.position.set(-6, 12, 5);
    scene.add(sun);
    const fill = new THREE.DirectionalLight(0x9ff3ec, 0.7);
    fill.position.set(8, 5, -6);
    scene.add(fill);

    const count = COLS * ROWS;
    const centers: { x: number; z: number }[] = [];
    for (let j = 0; j < ROWS; j++) {
      for (let i = 0; i < COLS; i++) {
        // Offset alternate rows: a packed hex-ish floor, like real tank halls.
        const off = j % 2 ? SPACING * 0.5 : 0;
        centers.push({
          x: (i - (COLS - 1) / 2) * SPACING + off - SPACING * 0.25,
          z: (j - (ROWS - 1) / 2) * SPACING * 0.88,
        });
      }
    }

    // Tank walls: a faceted lathe ring.
    const profile = [
      new THREE.Vector2(0.8, 0),
      new THREE.Vector2(0.96, 0),
      new THREE.Vector2(0.96, 0.34),
      new THREE.Vector2(0.8, 0.34),
      new THREE.Vector2(0.8, 0),
    ];
    const ringGeo = new THREE.LatheGeometry(profile, 36);
    const ringMat = new THREE.MeshStandardMaterial({ color: INK, flatShading: true, roughness: 0.55, metalness: 0.1 });
    const rings = new THREE.InstancedMesh(ringGeo, ringMat, count);

    // Water surface.
    const waterGeo = new THREE.CylinderGeometry(0.8, 0.8, 0.08, 36);
    const waterMat = new THREE.MeshStandardMaterial({ color: 0xffffff, flatShading: true, roughness: 0.25, metalness: 0 });
    const water = new THREE.InstancedMesh(waterGeo, waterMat, count);
    water.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3);

    // Agents: faceted orange gems hovering over some tanks.
    const agentIdx: number[] = [];
    for (let k = 0; k < count; k++) {
      const i = k % COLS;
      const j = Math.floor(k / COLS);
      if ((i * 7 + j * 13) % 9 === 0) agentIdx.push(k);
    }
    const agentGeo = new THREE.IcosahedronGeometry(0.26, 0);
    const agentMat = new THREE.MeshStandardMaterial({ color: TAG, flatShading: true, roughness: 0.35, metalness: 0.05 });
    const agents = new THREE.InstancedMesh(agentGeo, agentMat, agentIdx.length);
    const agentState = agentIdx.map((k, n) => ({
      k,
      phase: n * 1.7,
      x: centers[k].x,
      z: centers[k].z,
    }));

    const world = new THREE.Group();
    world.add(rings, water, agents);
    scene.add(world);

    // Cursor → floor plane.
    const raycaster = new THREE.Raycaster();
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.1);
    const ndc = new THREE.Vector2();
    const hit = new THREE.Vector3();
    const pointer = { x: 0, z: 0, active: false, tx: 0, tz: 0, lastRipple: 0, lx: 0, lz: 0 };
    const ripples: Ripple[] = [];

    function resize() {
      const w = host!.clientWidth || 1;
      const h = host!.clientHeight || 1;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      // Frame about 26 world units across on wide screens, fewer on tall ones.
      const target = camera.aspect >= 1 ? 35 : 17 + camera.aspect * 12;
      const dist = target / (2 * Math.tan((camera.fov * Math.PI) / 360) * Math.max(camera.aspect, 0.55));
      const tilt = 0.9; // radians above the floor
      camera.position.set(0, Math.sin(tilt) * dist, Math.cos(tilt) * dist);
      camera.lookAt(lookAt);
      camera.updateProjectionMatrix();
    }

    function toWorld(clientX: number, clientY: number) {
      const rect = renderer.domElement.getBoundingClientRect();
      ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      return raycaster.ray.intersectPlane(plane, hit) ? hit : null;
    }

    function addRipple(x: number, z: number, amp: number, t: number) {
      ripples.push({ x, z, t0: t, amp });
      if (ripples.length > 7) ripples.shift();
    }

    const clock = new THREE.Clock();
    function onMove(e: PointerEvent) {
      const p = toWorld(e.clientX, e.clientY);
      if (!p) return;
      pointer.tx = p.x;
      pointer.tz = p.z;
      if (!pointer.active) {
        pointer.x = p.x;
        pointer.z = p.z;
        pointer.lx = p.x;
        pointer.lz = p.z;
      }
      pointer.active = true;
      const t = clock.elapsedTime;
      const moved = Math.hypot(p.x - pointer.lx, p.z - pointer.lz);
      if (moved > 2.1 && t - pointer.lastRipple > 0.12) {
        addRipple(p.x, p.z, 0.45, t);
        pointer.lastRipple = t;
        pointer.lx = p.x;
        pointer.lz = p.z;
      }
    }
    function onDown(e: PointerEvent) {
      const p = toWorld(e.clientX, e.clientY);
      if (p) addRipple(p.x, p.z, 1, clock.elapsedTime);
    }
    function onLeave() {
      pointer.active = false;
    }

    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const col = new THREE.Color();

    function frame() {
      const t = clock.elapsedTime;
      if (pointer.active) {
        pointer.x += (pointer.tx - pointer.x) * 0.14;
        pointer.z += (pointer.tz - pointer.z) * 0.14;
      }
      // Drop expired ripples.
      while (ripples.length && t - ripples[0].t0 > 3.4) ripples.shift();

      for (let k = 0; k < count; k++) {
        const { x, z } = centers[k];
        let w = 0.035 * Math.sin(0.55 * x + 0.38 * z - t * 0.9); // idle swell
        for (const r of ripples) {
          const age = t - r.t0;
          const d = Math.hypot(x - r.x, z - r.z);
          const front = age * 6.2;
          const band = Math.exp(-((d - front) * (d - front)) / 1.6);
          w += r.amp * band * Math.exp(-age * 0.95) * Math.cos((d - front) * 2.4);
        }
        let glow = 0;
        if (pointer.active) {
          const dd = (x - pointer.x) ** 2 + (z - pointer.z) ** 2;
          glow = Math.exp(-dd / 5.5);
        }
        const lift = w * 0.34;
        // ring
        pos.set(x, Math.max(0, lift * 0.35), z);
        scl.set(1, 1 + glow * 0.5, 1);
        m4.compose(pos, q.identity(), scl);
        rings.setMatrixAt(k, m4);
        // water
        pos.set(x, 0.2 + lift + glow * 0.08, z);
        scl.set(1, 1, 1);
        m4.compose(pos, q.identity(), scl);
        water.setMatrixAt(k, m4);
        const heat = Math.min(1, Math.max(0, w * 1.4 + glow * 0.85));
        col.copy(WATER_BASE).lerp(WATER_HOT, heat);
        water.setColorAt(k, col);
      }
      rings.instanceMatrix.needsUpdate = true;
      water.instanceMatrix.needsUpdate = true;
      if (water.instanceColor) water.instanceColor.needsUpdate = true;

      for (let n = 0; n < agentState.length; n++) {
        const a = agentState[n];
        const c = centers[a.k];
        let tx = c.x;
        let tz = c.z;
        if (pointer.active) {
          const dx = pointer.x - c.x;
          const dz = pointer.z - c.z;
          const dist = Math.hypot(dx, dz);
          const pull = Math.exp(-dist / 4.2) * 1.5;
          tx += (dx / (dist || 1)) * pull;
          tz += (dz / (dist || 1)) * pull;
        }
        a.x += (tx - a.x) * 0.08;
        a.z += (tz - a.z) * 0.08;
        const bob = 0.95 + 0.16 * Math.sin(t * 1.3 + a.phase);
        pos.set(a.x, bob, a.z);
        e.set(t * 0.6 + a.phase, t * 0.9 + a.phase * 0.5, 0);
        q.setFromEuler(e);
        const s = 1 + 0.1 * Math.sin(t * 2 + a.phase);
        scl.set(s, s, s);
        m4.compose(pos, q, scl);
        agents.setMatrixAt(n, m4);
      }
      agents.instanceMatrix.needsUpdate = true;
      renderer.render(scene, camera);
    }

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(host);

    let raf = 0;
    let visible = true;
    let running = false;
    function loop() {
      if (!visible || document.hidden) {
        running = false;
        return;
      }
      clock.getElapsedTime();
      frame();
      raf = requestAnimationFrame(loop);
    }
    function start() {
      if (running || still) return;
      running = true;
      raf = requestAnimationFrame(loop);
    }

    if (still) {
      clock.start();
      frame();
    } else {
      clock.start();
      start();
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerdown', onDown, { passive: true });
      document.addEventListener('pointerleave', onLeave);
      // Gentle opening ripples so the floor reads as water before any input.
      addRipple(-4, 1, 0.8, 0);
      addRipple(5, -2, 0.6, 0.5);
    }

    const io = new IntersectionObserver(
      (entries) => {
        visible = entries[0]?.isIntersecting ?? true;
        if (visible) start();
      },
      { threshold: 0 },
    );
    io.observe(host);
    const onVis = () => {
      if (!document.hidden) start();
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      cancelAnimationFrame(raf);
      running = false;
      ro.disconnect();
      io.disconnect();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', onDown);
      document.removeEventListener('pointerleave', onLeave);
      document.removeEventListener('visibilitychange', onVis);
      ringGeo.dispose();
      ringMat.dispose();
      waterGeo.dispose();
      waterMat.dispose();
      agentGeo.dispose();
      agentMat.dispose();
      rings.dispose();
      water.dispose();
      agents.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  return <div ref={hostRef} className={className} />;
}
