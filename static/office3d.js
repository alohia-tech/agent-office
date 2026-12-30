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
  let bounds = null;                 // the floor area in use, so the camera can fit it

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

    // The floor area the rooms and cinema cover.
    const areas = [...layout.rooms, layout.cinema];
    bounds = {
      x0: Math.min(...areas.map(a => a.x - a.w / 2)), x1: Math.max(...areas.map(a => a.x + a.w / 2)),
      z0: Math.min(...areas.map(a => a.z - a.d / 2)), z1: Math.max(...areas.map(a => a.z + a.d / 2)),
    };
    const ground = box(bounds.x1 - bounds.x0 + 3, 0.2, bounds.z1 - bounds.z0 + 3, COLORS.floor);
    ground.position.set((bounds.x0 + bounds.x1) / 2, -0.15, (bounds.z0 + bounds.z1) / 2);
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
    labels.push({ el: label("Cinema (idle agents)", "room-tag"), pos: new THREE.Vector3(c.x, 0, c.z + c.d / 2 + 1.5) });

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
      resize();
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

  // Fit the whole office in the view, then apply the user's scroll zoom.
  function resize() {
    const w = container.clientWidth || 800, h = container.clientHeight || 500;
    let cx = 0, cy = 0, view = 14;   // view = half the visible height, in metres
    if (bounds) {
      camera.updateMatrixWorld();
      const xs = [], ys = [], v = new THREE.Vector3();
      for (const x of [bounds.x0 - 1.5, bounds.x1 + 1.5])
        for (const z of [bounds.z0 - 1.5, bounds.z1 + 1.5])
          for (const y of [0, 2]) {
            v.set(x, y, z).applyMatrix4(camera.matrixWorldInverse);
            xs.push(v.x); ys.push(v.y);
          }
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      cx = (x0 + x1) / 2; cy = (y0 + y1) / 2;
      const pad = 16;                // pixels kept free on every side
      view = Math.max((y1 - y0) / 2 * h / (h - 2 * pad), (x1 - x0) / 2 * h / Math.max(w - 2 * pad, 1));
    }
    view /= zoom;
    const half = view * w / h;
    camera.left = cx - half; camera.right = cx + half;
    camera.top = cy + view; camera.bottom = cy - view;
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
  const GAP = 4;  // pixels between tags

  // Put each tag above its 3D point. Tags that would overlap move up to the
  // next free spot, or down if there is no room left above.
  function placeTags(items) {
    const w = container.clientWidth || 800, h = container.clientHeight || 500;
    const placed = [];
    for (const it of items) {
      tmp.copy(it.pos).project(camera);
      it.x = (tmp.x + 1) / 2 * w;
      it.y = (1 - tmp.y) / 2 * h;
      it.w = it.el.offsetWidth || 0;
      it.h = it.el.offsetHeight || 0;
    }
    // Agent tags get first pick, front of the office first; room names fit around them.
    items.sort((a, b) => (a.room - b.room) || (b.y - a.y));
    for (const it of items) {
      const inView = it.x >= 0 && it.x <= w && it.y >= 0 && it.y <= h;
      let left = it.x - it.w / 2;
      if (inView) left = Math.max(GAP, Math.min(left, w - it.w - GAP));
      const hit = (top) => placed.find(p => left < p.left + p.w + GAP && left + it.w + GAP > p.left
                                         && top < p.top + p.h + GAP && top + it.h + GAP > p.top);
      const start = inView ? Math.max(GAP, it.y - it.h) : it.y - it.h;
      let top = start, other;
      while ((other = hit(top))) top = other.top - it.h - GAP - 0.5;
      if (inView && top < 0) {
        top = start;
        while ((other = hit(top))) top = other.top + other.h + GAP + 0.5;
      }
      placed.push({ left, top, w: it.w, h: it.h });
      it.el.style.transform = `translate(${left}px, ${top}px)`;
    }
  }

  function frame(t = 0) {
    camera.updateMatrixWorld();  // so the floating tags line up with the 3D figures
    const tags = labels.map(l => ({ el: l.el, pos: l.pos, room: 1 }));
    for (const f of Object.values(figures)) {
      // Walk a little closer to the target each frame (smooth movement).
      const p = f.figure.position;
      p.x += (f.target.x - p.x) * 0.06;
      p.z += (f.target.z - p.z) * 0.06;
      // Working agents bob as they type.
      p.y = f.status === "working" ? Math.abs(Math.sin(t / 180)) * 0.08 : 0;
      tags.push({ el: f.tag, pos: new THREE.Vector3(p.x, 2.1, p.z), room: 0 });
    }
    placeTags(tags);
    renderer.render(scene, camera);
  }

  function loop(t) { frame(t); requestAnimationFrame(loop); }

  resize();
  window.addEventListener("resize", resize);
  if (opts.animate !== false) requestAnimationFrame(loop);

  return { update, frame, scene, figures };
}
