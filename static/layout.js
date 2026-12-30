// layout.js - where everything goes in the 3D office.
// Plain maths, no Three.js, so it is easy to read and to test.
//
// The floor is a grid measured in "metres". x runs left/right, z runs
// back/front. Each team gets a room along the back; the cinema sits in front.

export const ROOM_W = 8;      // room width
export const ROOM_D = 7;      // room depth
export const ROOM_GAP = 1.5;  // corridor between rooms
export const CINEMA_D = 6;    // cinema depth

export function computeLayout(desks) {
  // One room per team, in the order teams first appear.
  const teams = [];
  for (const d of desks) if (!teams.includes(d.team)) teams.push(d.team);

  const totalW = teams.length * ROOM_W + (teams.length - 1) * ROOM_GAP;
  const left = -totalW / 2;

  const rooms = teams.map((team, i) => ({
    team,
    x: left + i * (ROOM_W + ROOM_GAP) + ROOM_W / 2,  // room centre
    z: -ROOM_D / 2 - 1,
    w: ROOM_W,
    d: ROOM_D,
  }));

  // The cinema: a wide room in front of the offices, screen at the front edge.
  const cinema = { x: 0, z: CINEMA_D / 2 + 1.5, w: Math.max(totalW, 10), d: CINEMA_D };
  const seatsPerRow = 6;

  const agents = desks.map((d, i) => {
    const room = rooms[teams.indexOf(d.team)];
    const inTeam = desks.filter(x => x.team === d.team);
    const k = inTeam.indexOf(d);           // this agent's place in its room
    const col = k % 2, row = Math.floor(k / 2);
    const desk = {
      x: room.x + (col === 0 ? -2 : 2),
      z: room.z - 1.5 + row * 3,
    };
    const chair = { x: desk.x, z: desk.z + 1.1 };  // where the agent sits to work
    const seat = {                                  // their seat in the cinema
      x: cinema.x - 3.75 + (i % seatsPerRow) * 1.5,
      z: cinema.z - 0.5 + Math.floor(i / seatsPerRow) * 1.6,
    };
    // Idle agents relax in the cinema; everyone else is at their desk.
    const target = d.status === "idle" ? seat : chair;
    return { key: d.key, name: d.name, status: d.status, bubble: d.bubble, desk, chair, seat, target };
  });

  return { rooms, cinema, agents };
}
