// office3d.js - the 3D isometric office, drawn with Three.js.
//
// createOffice(container) builds the scene once. Every time the page gets
// fresh data from the server it calls office.update(data), and the agents
// walk to their desk (working, draft ready) or to the cinema (idle).

import * as THREE from "three";
import { computeLayout } from "./layout.js";

const COLORS = {
  floor: 0xf1ede4,
  rooms: [0xdbeafe, 0xfce7f3, 0xdcfce7, 0xfef3c7, 0xede9fe],  // one pastel per team
  wall: 0xffffff,
  desk: 0x9a7b5f,
  cinemaFloor: 0x312e81,
  seat: 0xb91c1c,
  screen: 0x93c5fd,
  status: { idle: 0x9ca3af, working: 0xf59e0b, draft_ready: 0x22c55e },
};

function box(w, h, d, color, opts = {}) {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(w, h, d),
    new THREE.MeshStandardMaterial({ color, ...opts })
  );
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

// A simple figure: a rounded body and a head. The body colour shows status.
function makeAgentFigure() {
  const g = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.CapsuleGeometry(0.32, 0.6, 4, 12),
    new THREE.MeshStandardMaterial({ color: COLORS.status.idle })
  );
  body.position.y = 0.65;
  const head = new THREE.Mesh(
    new THREE.SphereGeometry(0.26, 16, 12),
    new THREE.MeshStandardMaterial({ color: 0xf5d0b5 })
  );
  head.position.y = 1.35;
  body.castShadow = head.castShadow = true;
  g.add(body, head);
  g.userData.body = body;
  return g;
}

export function createOffice(container, opts = {}) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xe8eef5);

  // An orthographic camera looking down at 45 degrees gives the isometric look.
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 200);
  camera.position.set(22, 20, 22);
  camera.lookAt(0, 0, 0);

  const renderer = opts.renderer || new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio?.(Math.min(window.devicePixelRatio || 1, 2));
  if (renderer.shadowMap) renderer.shadowMap.enabled = true;
  container.appendChild(renderer.domElement);

  // Layer for the HTML name tags and speech bubbles that float over the 3D view.
  const overlay = document.createElement("div");
  overlay.className = "office-overlay";
  container.appendChild(overlay);

  scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4);
  sun.position.set(10, 20, 8);
  sun.castShadow = true;
  sun.shadow.camera.left = sun.shadow.camera.bottom = -25;
  sun.shadow.camera.right = sun.shadow.camera.top = 25;
  scene.add(sun);

  let zoom = 1;
  const world = new THREE.Group();   // rooms, desks, cinema (rebuilt if the team list changes)
  scene.add(world);
  const figures = {};                // agent key -> { figure, monitor, tag }
  const labels = [];                 // room name tags: { el, pos }
  let layoutKey = "";

  function label(text, className) {
    const el = document.createElement("div");
    el.className = className;
    el.textContent = text;
    overlay.appendChild(el);
    return el;
  }

  function buildWorld(layout) {
    world.clear();
    overlay.replaceChildren();
    labels.length = 0;
    for (const k of Object.keys(figures)) delete figures[k];

    const ground = box(80, 0.2, 60, COLORS.floor);
    ground.position.y = -0.15;
    world.add(ground);

    layout.rooms.forEach((r, i) => {
      const floor = box(r.w, 0.1, r.d, COLORS.rooms[i % COLORS.rooms.length]);
      floor.position.set(r.x, 0, r.z);
      const back = box(r.w, 1.6, 0.15, COLORS.wall);
      back.position.set(r.x, 0.8, r.z - r.d / 2);
      const side = box(0.15, 1.6, r.d, COLORS.wall);
      side.position.set(r.x - r.w / 2, 0.8, r.z);
      world.add(floor, back, side);
      labels.push({ el: label(r.team, "room-tag"), pos: new THREE.Vector3(r.x, 2.2, r.z - r.d / 2) });
    });

    // The cinema for idle agents: dark floor, a glowing screen, rows of seats.
    const c = layout.cinema;
    const cfloor = box(c.w, 0.1, c.d, COLORS.cinemaFloor);
    cfloor.position.set(c.x, 0, c.z);
    const screen = box(c.w * 0.6, 2.2, 0.1, COLORS.screen, { emissive: COLORS.screen, emissiveIntensity: 0.6 });
    screen.position.set(c.x, 1.6, c.z + c.d / 2);
    world.add(cfloor, screen);
    labels.push({ el: label("Cinema (idle agents)", "room-tag"), pos: new THREE.Vector3(c.x, 3.2, c.z + c.d / 2) });

    for (const a of layout.agents) {
      // Desk with a monitor; the monitor lights up while the agent works.
      const desk = box(1.8, 0.75, 0.9, COLORS.desk);
      desk.position.set(a.desk.x, 0.4, a.desk.z);
      const monitor = box(0.9, 0.6, 0.08, 0x1f2937, { emissive: 0x000000 });
      monitor.position.set(a.desk.x, 1.1, a.desk.z - 0.2);
      const seat = box(0.9, 0.35, 0.8, COLORS.seat);
      seat.position.set(a.seat.x, 0.2, a.seat.z + 0.25);
      world.add(desk, monitor, seat);

      const figure = makeAgentFigure();
      figure.position.set(a.target.x, 0, a.target.z);
      world.add(figure);
      const tag = label("", "agent-tag");
      figures[a.key] = { figure, monitor, tag, target: a.target, status: a.status };
    }
  }

  function update(data) {
    const layout = computeLayout(data.desks);
    // Only rebuild the rooms when the set of agents or teams changes.
    const key = data.desks.map(d => d.key + ":" + d.team).join("|");
    if (key !== layoutKey) {
      buildWorld(layout);
      layoutKey = key;
    }
    for (const a of layout.agents) {
      const f = figures[a.key];
      f.target = a.target;
      f.status = a.status;
      f.figure.userData.body.material.color.setHex(COLORS.status[a.status] || COLORS.status.idle);
      f.monitor.material.emissive.setHex(a.status === "working" ? 0x60a5fa : 0x000000);
      f.tag.replaceChildren();
      const name = document.createElement("b");
      name.textContent = a.name;
      const bubble = document.createElement("span");
      bubble.textContent = a.bubble;
      f.tag.append(name, bubble);
      f.tag.dataset.status = a.status;
    }
  }

  function resize() {
    const w = container.clientWidth || 800, h = container.clientHeight || 500;
    const view = 14 / zoom, aspect = w / h;
    camera.left = -view * aspect; camera.right = view * aspect;
    camera.top = view; camera.bottom = -view;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  }

  // Scroll to zoom. (Kept simple on purpose: no camera rotation.)
  container.addEventListener("wheel", (e) => {
    e.preventDefault();
    zoom = Math.min(2.5, Math.max(0.6, zoom * (e.deltaY < 0 ? 1.1 : 0.9)));
    resize();
  }, { passive: false });

  const tmp = new THREE.Vector3();
  function place(el, pos) {
    tmp.copy(pos).project(camera);
    const w = container.clientWidth || 800, h = container.clientHeight || 500;
    el.style.transform = `translate(-50%, -100%) translate(${(tmp.x + 1) / 2 * w}px, ${(1 - tmp.y) / 2 * h}px)`;
  }

  function frame(t = 0) {
    camera.updateMatrixWorld();  // so the floating tags line up with the 3D figures
    for (const f of Object.values(figures)) {
      // Walk a little closer to the target each frame (smooth movement).
      const p = f.figure.position;
      p.x += (f.target.x - p.x) * 0.06;
      p.z += (f.target.z - p.z) * 0.06;
      // Working agents bob as they type.
      p.y = f.status === "working" ? Math.abs(Math.sin(t / 180)) * 0.08 : 0;
      place(f.tag, new THREE.Vector3(p.x, 2.1, p.z));
    }
    for (const l of labels) place(l.el, l.pos);
    renderer.render(scene, camera);
  }

  function loop(t) { frame(t); requestAnimationFrame(loop); }

  resize();
  window.addEventListener("resize", resize);
  if (opts.animate !== false) requestAnimationFrame(loop);

  return { update, frame, scene, figures };
}
