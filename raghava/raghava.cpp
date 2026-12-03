// Raghava transition planner - Flybit Composer
//
// Plans the flight of a whole fleet from one formation to the next:
//   1. which drone goes to which place   (optimal assignment, with a proof)
//   2. how close any two drones ever get  (exact, in closed form - not sampled)
//   3. how long the flight has to take    (speed and acceleration limits)
//   4. when drones would come too close: how far the formations have to open up
//      for the flight, so that they do not
//
// THE MATHEMATICS
//
// Every drone flies a straight line from its start a_i to its goal b_i, and all
// of them follow the same clock s(t), 0 -> 1:   p_i(t) = a_i + s(t) (b_i - a_i).
//
// The assignment minimises the SUM OF SQUARED distances  sum |a_i - b_p(i)|^2.
// In such an assignment no exchange of two goals lowers the sum, which for every
// pair i, j means                (a_i - a_j) . (b_i - b_j) >= 0.             (*)
// With r0 = a_i - a_j and r1 = b_i - b_j the two drones are r(s) = (1-s) r0 + s r1
// apart, and by (*)
//      |r(s)|^2 = (1-s)^2 |r0|^2 + s^2 |r1|^2 + 2 s (1-s) r0.r1
//              >= ((1-s)^2 + s^2) D^2  >=  D^2 / 2
// where D is the smallest distance between two drones in either formation.
// So the drones never come closer than D / sqrt(2), whatever the formations look
// like. (Turpin, Michael, Kumar: "CAPT: Concurrent assignment and planning of
// trajectories for multiple robots", Int. J. Robotics Research 33, 2014.)
//
// The assignment is found by shortest augmenting paths with potentials (Kuhn 1955,
// Munkres 1957, Jonker & Volgenant 1987) and proven afterwards by its dual
// certificate: u_i + v_j <= c_ij everywhere, with equality on the chosen pairs.
// Condition (*) itself is then checked pair by pair, independently of the solver.
//
// D / sqrt(2) is a guarantee, not the result. The true closest approach of every
// pair is computed in closed form: r(s) is a straight line, and its closest point
// to the origin is exact. The number reported is not an estimate.
//
// OPENING UP.  When that closest approach is under the wanted distance (formations
// that are themselves tight), the flight is done in three moves:
//      a  ->  M a      the start formation opens up          (M = diag(kx, kx, kz) >= 1)
//      M a -> M b      the flight, same assignment
//      M b ->  b       the goal formation closes
// In the first and the third move the vector between two drones goes from r to M r
// along ((1-s) I + s M) r: every component only grows, so no two drones ever come
// closer than they are in the formation itself. In the second move the vector
// between two drones is M r(s), again a straight line, and its closest approach is
// computed exactly as before. The smallest opening that keeps the wanted distance
// is searched, the horizontal one first: flying sideways is cheap, climbing is not.
//
// build:  g++ -O3 -std=c++14 -march=core2 -mfpmath=sse -static -o raghava.exe raghava.cpp
// use:    raghava.exe <request.bin> <answer.json>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <vector>

typedef double real;
struct V3 { real x, y, z; };
static inline V3 sub(const V3& a, const V3& b) { return {a.x - b.x, a.y - b.y, a.z - b.z}; }
static inline real dot(const V3& a, const V3& b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
static inline real norm2(const V3& a) { return dot(a, a); }

static double now_ms() {
    using namespace std::chrono;
    return duration_cast<duration<double, std::milli>>(steady_clock::now().time_since_epoch()).count();
}

static inline real costf(const V3* a, const V3* b, int i, int j) { return norm2(sub(a[i], b[j])); }

// ------------------------------------------------------------------ assignment
struct Assignment {
    std::vector<int> goal, owner;         // goal[i]: place of drone i;  owner[j]: drone of place j
    std::vector<real> u, v;
    real dual_violation = 0;              // largest amount by which u_i + v_j exceeds c_ij   (0 = proven optimal)
    real slack_on_pairs = 0;              // largest |c - u - v| on the chosen pairs           (0 = tight)
    bool exact = true;
};

// Shortest augmenting paths with potentials. True after every augmentation:
//   u_i + v_j <= c_ij for every drone i and place j     (the potentials are feasible)
//   u_i + v_j  = c_ij for every matched pair             (matched pairs are tight)
// With every drone matched, these two prove the matching optimal.
// The cost |a_i - b_j|^2 is worked out from the coordinates as it goes: no n x n
// table is kept, so ten thousand drones need a few megabytes.
static void solve_exact(const std::vector<V3>& A, const std::vector<V3>& B, Assignment& R) {
    const int n = (int)A.size();
    const V3* a = A.data();
    const V3* b = B.data();
    R.goal.assign(n, -1); R.owner.assign(n, -1); R.u.assign(n, 0); R.v.assign(n, 0);
    std::vector<real>& u = R.u; std::vector<real>& v = R.v;
    std::vector<int>& goal = R.goal; std::vector<int>& owner = R.owner;

    // a head start: u_i = cheapest place of drone i, v_j = what is left of the cheapest
    // drone for place j, and that drone takes the place if it is still free.
    for (int i = 0; i < n; i++) {
        real mn = costf(a, b, i, 0);
        for (int j = 1; j < n; j++) { real c = costf(a, b, i, j); if (c < mn) mn = c; }
        u[i] = mn;
    }
    for (int j = 0; j < n; j++) {
        real mn = costf(a, b, 0, j) - u[0]; int im = 0;
        for (int i = 1; i < n; i++) { real c = costf(a, b, i, j) - u[i]; if (c < mn) { mn = c; im = i; } }
        v[j] = mn;
        if (goal[im] < 0) { goal[im] = j; owner[j] = im; }
    }

    // The search keeps the places not yet in the tree side by side in plain arrays
    // (coordinates, potential, best distance so far), so the inner loop is a straight run over memory.
    std::vector<real> bx(n), by(n), bz(n), bv(n), d(n);
    std::vector<int> id(n), from(n);          // id: which place sits in this slot; from: tree place it was reached through
    std::vector<int> way(n);                  // per place: the tree place before it (-1: the start row)
    std::vector<real> dist(n);                // per place in the tree: its distance from the start
    std::vector<int> tree; tree.reserve(n);
    for (int start = 0; start < n; start++) {
        if (goal[start] >= 0) continue;
        int m = n;
        for (int j = 0; j < n; j++) { bx[j] = b[j].x; by[j] = b[j].y; bz[j] = b[j].z; bv[j] = v[j]; d[j] = 1e300; id[j] = j; from[j] = -1; }
        tree.clear();
        int row = start, through = -1, last = -1;
        real base = 0;                        // distance of `row` from the start
        while (true) {
            const real ax = a[row].x, ay = a[row].y, az = a[row].z, off = base - u[row];
            real best = 1e300; int slot = -1;
            for (int k = 0; k < m; k++) {
                const real dx = ax - bx[k], dy = ay - by[k], dz = az - bz[k];
                const real cand = (dx * dx + dy * dy + dz * dz) - bv[k] + off;
                if (cand < d[k]) { d[k] = cand; from[k] = through; }
                if (d[k] < best) { best = d[k]; slot = k; }
            }
            if (best < base) best = base;     // rounding only: distances never go down along the search
            const int j = id[slot];
            way[j] = from[slot]; dist[j] = best;
            // take that place out of the arrays (the last slot moves into the gap)
            m--;
            bx[slot] = bx[m]; by[slot] = by[m]; bz[slot] = bz[m]; bv[slot] = bv[m]; d[slot] = d[m]; id[slot] = id[m]; from[slot] = from[m];
            if (owner[j] < 0) { last = j; break; }          // a free place: the path is complete
            tree.push_back(j);
            row = owner[j]; through = j; base = best;
        }
        // potentials: every row and place of the tree moves by what was left of its distance to the end
        const real end = dist[last];
        u[start] += end;
        for (int j : tree) { const real gap = end - dist[j]; u[owner[j]] += gap; v[j] -= gap; }
        // turn the path over
        int j = last;
        while (j >= 0) {
            const int before = way[j];
            const int r = before < 0 ? start : owner[before];
            owner[j] = r; goal[r] = j;
            j = before;
        }
    }
}

// For very large fleets: start from any assignment and exchange the goals of two
// drones for as long as that lowers the sum. What is left satisfies (*) for every
// pair - which is all the D / sqrt(2) guarantee needs - without being the very
// shortest assignment.
static long long exchange_until_stable(const std::vector<V3>& A, const std::vector<V3>& B, std::vector<int>& goal, int max_passes) {
    const int n = (int)A.size(); long long total = 0;
    for (int pass = 0; pass < max_passes; pass++) {
        long long done = 0;
        for (int i = 0; i < n; i++) {
            const V3 ai = A[i];
            for (int j = i + 1; j < n; j++) {
                const V3 da = sub(ai, A[j]);
                const V3 db = sub(B[goal[i]], B[goal[j]]);
                if (dot(da, db) < -1e-9) { std::swap(goal[i], goal[j]); done++; }
            }
        }
        total += done;
        if (!done) return total;
    }
    return -total - 1;       // did not settle
}

static void certificate(const std::vector<V3>& A, const std::vector<V3>& B, Assignment& R) {
    const int n = (int)A.size(); const V3* a = A.data(); const V3* b = B.data();
    R.dual_violation = 0; R.slack_on_pairs = 0;
    for (int i = 0; i < n; i++) {
        real tight = std::fabs(costf(a, b, i, R.goal[i]) - R.u[i] - R.v[R.goal[i]]);
        if (tight > R.slack_on_pairs) R.slack_on_pairs = tight;
        const real ui = R.u[i]; real worst = 0;
        for (int j = 0; j < n; j++) { real g = ui + R.v[j] - costf(a, b, i, j); if (g > worst) worst = g; }
        if (worst > R.dual_violation) R.dual_violation = worst;
    }
}

// ------------------------------------------------------------------ clearance
static real min_separation(const std::vector<V3>& P) {
    real best = 1e300; const int n = (int)P.size();
    for (int i = 0; i < n; i++) for (int j = i + 1; j < n; j++) { real d = norm2(sub(P[i], P[j])); if (d < best) best = d; }
    return std::sqrt(best);
}

struct Closest { real distance; real at; int i, j; long long under; };

// Exact closest approach of every pair when the formations are opened by (kx, kx, kz).
// r(s) = r0 + s (r1 - r0) is a straight line: the point nearest to the origin is at
// s* = -r0.e / e.e, clamped to the flight.
static Closest closest_approach(const std::vector<V3>& A, const std::vector<V3>& G, real kx, real kz, real wanted) {
    const int n = (int)A.size();
    Closest c = {1e300, 0, -1, -1, 0};
    const real w2 = wanted * wanted;
    real best = 1e300;
    for (int i = 0; i < n; i++) {
        const V3 ai = A[i], gi = G[i];
        for (int j = i + 1; j < n; j++) {
            const real r0x = (ai.x - A[j].x) * kx, r0y = (ai.y - A[j].y) * kx, r0z = (ai.z - A[j].z) * kz;
            const real ex = (gi.x - G[j].x) * kx - r0x, ey = (gi.y - G[j].y) * kx - r0y, ez = (gi.z - G[j].z) * kz - r0z;
            const real ee = ex * ex + ey * ey + ez * ez;
            real s = ee > 0 ? -(r0x * ex + r0y * ey + r0z * ez) / ee : 0;
            if (s < 0) s = 0; else if (s > 1) s = 1;
            const real px = r0x + ex * s, py = r0y + ey * s, pz = r0z + ez * s;
            const real d2 = px * px + py * py + pz * pz;
            if (d2 < w2) c.under++;
            if (d2 < best) { best = d2; c.at = s; c.i = i; c.j = j; }
        }
    }
    c.distance = n > 1 ? std::sqrt(best) : 1e9;
    return c;
}

// the clock of a smooth flight is the minimum-jerk polynomial: at rest and
// unaccelerated at both ends. Its peak speed and acceleration, per 1/T and 1/T^2:
static const real PEAK_V = 1.875, PEAK_A = 5.7735026919;

struct Limits { real v_xy, v_up, v_down, accel; };

static real shortest_time(real far_xy, real far_up, real far_down, real far, const Limits& L) {
    real need = 0;
    if (L.v_xy > 0) need = std::max(need, PEAK_V * far_xy / L.v_xy);
    if (L.v_up > 0) need = std::max(need, PEAK_V * far_up / L.v_up);
    if (L.v_down > 0) need = std::max(need, PEAK_V * far_down / L.v_down);
    if (L.accel > 0) need = std::max(need, std::sqrt(PEAK_A * far / L.accel));
    return need;
}

struct Box { real cx, cy, zlo, zhi, half; };       // centre, heights, largest horizontal distance from the centre

static Box box_of(const std::vector<V3>& P) {
    real x0 = 1e300, x1 = -1e300, y0 = 1e300, y1 = -1e300, z0 = 1e300, z1 = -1e300;
    for (const V3& p : P) { x0 = std::min(x0, p.x); x1 = std::max(x1, p.x); y0 = std::min(y0, p.y); y1 = std::max(y1, p.y); z0 = std::min(z0, p.z); z1 = std::max(z1, p.z); }
    Box b = {(x0 + x1) / 2, (y0 + y1) / 2, z0, z1, 0};
    for (const V3& p : P) b.half = std::max(b.half, std::sqrt((p.x - b.cx) * (p.x - b.cx) + (p.y - b.cy) * (p.y - b.cy)));
    return b;
}

// the height around which a formation opens: its middle, moved as little as needed to stay between floor and ceiling
static real centre_height(const Box& b, real kz, real floor, real ceiling) {
    real c = (b.zlo + b.zhi) / 2;
    const real lo = std::min(floor, b.zlo);
    if (c + (b.zlo - c) * kz < lo && kz > 1) c = (lo - b.zlo * kz) / (1 - kz);
    if (c + (b.zhi - c) * kz > ceiling && kz > 1) c = (ceiling - b.zhi * kz) / (1 - kz);
    return c;
}

// ------------------------------------------------------------------ main
#pragma pack(push, 1)
struct Header {
    char magic[8];           // "RGHV2"
    int32_t n, flags;        // flags: 1 = never open the formations, 2 = always the exact assignment
    double clearance;        // wanted distance between drones in flight (m)
    double v_xy, v_up, v_down, accel;
    double fixed_duration;   // > 0: the flight takes this long (s); 0: as short as the limits allow
    double floor, ceiling;   // heights the drones stay between while the formations are open (m)
    double max_open;         // the formations never open by more than this factor
    double exact_up_to;      // fleets up to this size get the exact assignment
};
#pragma pack(pop)

int main(int argc, char** argv) {
    if (argc < 3) { fprintf(stderr, "usage: raghava <request.bin> <answer.json>\n"); return 2; }
    FILE* in = fopen(argv[1], "rb");
    if (!in) { fprintf(stderr, "cannot open %s\n", argv[1]); return 2; }
    Header h;
    if (fread(&h, sizeof(h), 1, in) != 1 || strncmp(h.magic, "RGHV2", 5) != 0 || h.n < 1 || h.n > 20000) { fprintf(stderr, "bad request\n"); return 2; }
    const int n = h.n;
    std::vector<V3> A(n), B(n);
    if (fread(A.data(), sizeof(V3), n, in) != (size_t)n || fread(B.data(), sizeof(V3), n, in) != (size_t)n) { fprintf(stderr, "short request\n"); return 2; }
    fclose(in);
    for (int i = 0; i < n; i++) if (!std::isfinite(A[i].x + A[i].y + A[i].z + B[i].x + B[i].y + B[i].z)) { fprintf(stderr, "a coordinate is not a number\n"); return 2; }
    const Limits L = {h.v_xy, h.v_up, h.v_down, h.accel};
    const double t0 = now_ms();

    // 1. the assignment
    Assignment S;
    const int exact_up_to = h.exact_up_to > 0 ? (int)h.exact_up_to : 2500;
    S.exact = n <= exact_up_to || (h.flags & 2);
    long long exchanges = 0;
    if (S.exact) {
        solve_exact(A, B, S);
        certificate(A, B, S);
        exchanges = exchange_until_stable(A, B, S.goal, 100);        // the independent check of (*): must find nothing to exchange
    } else {
        // greedy start (every place takes the nearest drone that is still free), then exchanges until none is left
        S.goal.assign(n, -1); S.owner.assign(n, -1);
        for (int j = 0; j < n; j++) {
            real mn = 1e300; int im = -1;
            for (int i = 0; i < n; i++) if (S.goal[i] < 0) { real c = costf(A.data(), B.data(), i, j); if (c < mn) { mn = c; im = i; } }
            S.goal[im] = j; S.owner[j] = im;
        }
        exchanges = exchange_until_stable(A, B, S.goal, 100000);
    }
    const double t1 = now_ms();
    std::vector<char> seen(n, 0); bool perm = true;
    for (int i = 0; i < n; i++) { int j = S.goal[i]; if (j < 0 || j >= n || seen[j]) perm = false; else seen[j] = 1; }
    if (!perm) { fprintf(stderr, "the assignment is not one drone per place\n"); return 1; }
    // (*) for every pair, counted once more from scratch
    long long crossing = 0;
    std::vector<V3> G(n);
    for (int i = 0; i < n; i++) G[i] = B[S.goal[i]];
    for (int i = 0; i < n; i++) for (int j = i + 1; j < n; j++) if (dot(sub(A[i], A[j]), sub(G[i], G[j])) < -1e-7) crossing++;
    real cost = 0; for (int i = 0; i < n; i++) cost += norm2(sub(A[i], G[i]));

    // 2. exact closest approach, flown as it is
    const real sep_start = n > 1 ? min_separation(A) : 1e9, sep_goal = n > 1 ? min_separation(B) : 1e9;
    const real sep = std::min(sep_start, sep_goal);
    // drones cannot be asked to stay further apart in flight than they stand in the formations
    const real wanted = std::min(h.clearance, sep) - 1e-6;
    const Closest plain = closest_approach(A, G, 1, 1, wanted);
    const double t2 = now_ms();

    // 3. opening up, if needed
    real kx = 1, kz = 1; Closest flown = plain; int tried = 0; bool opened = false, enough = plain.under == 0;
    const Box ba = box_of(A), bb = box_of(B);
    const real max_open = h.max_open > 1 ? h.max_open : 2.0;
    if (!enough && !(h.flags & 1) && n > 1) {
        const real room = h.ceiling - std::min(h.floor, std::min(ba.zlo, bb.zlo));
        real kz_max = max_open;
        if (ba.zhi > ba.zlo) kz_max = std::min(kz_max, room / (ba.zhi - ba.zlo));
        if (bb.zhi > bb.zlo) kz_max = std::min(kz_max, room / (bb.zhi - bb.zlo));
        if (kz_max < 1) kz_max = 1;
        real best_time = 1e300; Closest best_c = plain; real bkx = 1, bkz = 1; bool found = false;
        Closest most = plain; real mkx = 1, mkz = 1;                 // the widest gap seen, in case nothing is enough
        for (real z = 1; z <= kz_max + 1e-9 && !(found && z > bkz + 0.2); z += 0.05) {
            for (real x = (z == 1 ? 1.02 : 1.0); x <= max_open + 1e-9; x += 0.02) {
                Closest c = closest_approach(A, G, x, z, wanted); tried++;
                if (c.distance > most.distance) { most = c; mkx = x; mkz = z; }
                if (c.under == 0) {
                    // what this opening costs: the time to open the start and to close the goal
                    const real open_a = shortest_time(ba.half * (x - 1), (ba.zhi - ba.zlo) * (z - 1), (ba.zhi - ba.zlo) * (z - 1), std::hypot(ba.half * (x - 1), (ba.zhi - ba.zlo) * (z - 1)), L);
                    const real open_b = shortest_time(bb.half * (x - 1), (bb.zhi - bb.zlo) * (z - 1), (bb.zhi - bb.zlo) * (z - 1), std::hypot(bb.half * (x - 1), (bb.zhi - bb.zlo) * (z - 1)), L);
                    if (open_a + open_b < best_time) { best_time = open_a + open_b; best_c = c; bkx = x; bkz = z; found = true; }
                    break;      // a wider horizontal opening only costs more
                }
            }
        }
        if (found) { kx = bkx; kz = bkz; flown = best_c; opened = true; enough = true; }
        else if (most.distance > plain.distance + 1e-9) { kx = mkx; kz = mkz; flown = most; opened = true; }
    }
    const real ca = centre_height(ba, kz, h.floor, h.ceiling), cb = centre_height(bb, kz, h.floor, h.ceiling);

    // 4. durations of the three moves
    auto open_point = [&](const V3& p, const Box& b, real cz) { return V3{b.cx + (p.x - b.cx) * kx, b.cy + (p.y - b.cy) * kx, cz + (p.z - cz) * kz}; };
    real fxy = 0, fup = 0, fdn = 0, far = 0, oxy = 0, oup = 0, odn = 0, ofar = 0, gxy = 0, gup = 0, gdn = 0, gfar = 0;
    real lowest = 1e300, highest = -1e300;
    for (int i = 0; i < n; i++) {
        const V3 p = opened ? open_point(A[i], ba, ca) : A[i], q = opened ? open_point(G[i], bb, cb) : G[i];
        lowest = std::min(lowest, std::min(p.z, q.z)); highest = std::max(highest, std::max(p.z, q.z));
        V3 dd = sub(q, p);
        fxy = std::max(fxy, std::hypot(dd.x, dd.y)); far = std::max(far, std::sqrt(norm2(dd)));
        if (dd.z > 0) fup = std::max(fup, dd.z); else fdn = std::max(fdn, -dd.z);
        if (opened) {
            V3 o = sub(p, A[i]);
            oxy = std::max(oxy, std::hypot(o.x, o.y)); ofar = std::max(ofar, std::sqrt(norm2(o)));
            if (o.z > 0) oup = std::max(oup, o.z); else odn = std::max(odn, -o.z);
            V3 g = sub(G[i], q);
            gxy = std::max(gxy, std::hypot(g.x, g.y)); gfar = std::max(gfar, std::sqrt(norm2(g)));
            if (g.z > 0) gup = std::max(gup, g.z); else gdn = std::max(gdn, -g.z);
        }
    }
    const real need = std::max(1.0, shortest_time(fxy, fup, fdn, far, L));
    const real T = h.fixed_duration > 0 ? h.fixed_duration : need;
    const real t_open = opened ? std::max(1.0, shortest_time(oxy, oup, odn, ofar, L)) : 0;
    const real t_close = opened ? std::max(1.0, shortest_time(gxy, gup, gdn, gfar, L)) : 0;
    const double t3 = now_ms();

    FILE* out = fopen(argv[2], "w");
    if (!out) { fprintf(stderr, "cannot write %s\n", argv[2]); return 2; }
    fprintf(out, "{\n \"ok\": true,\n \"n\": %d,\n \"method\": \"%s\",\n \"cost\": %.9g,\n", n, S.exact ? "exact" : "exchange", cost);
    fprintf(out, " \"proof\": {\"dual_violation\": %.3g, \"slack_on_pairs\": %.3g, \"exchanges\": %lld, \"pairs_against_rule\": %lld},\n", S.dual_violation, S.slack_on_pairs, exchanges, crossing);
    fprintf(out, " \"separation_start\": %.4f,\n \"separation_goal\": %.4f,\n \"guaranteed\": %.4f,\n \"wanted\": %.4f,\n", sep_start, sep_goal, sep / std::sqrt(2.0), wanted);
    fprintf(out, " \"plain\": {\"clearance\": %.4f, \"at\": %.4f, \"drones\": [%d, %d], \"pairs_too_close\": %lld},\n", plain.distance, plain.at, plain.i, plain.j, plain.under);
    fprintf(out, " \"clearance\": %.4f,\n \"clearance_at\": %.4f,\n \"clearance_drones\": [%d, %d],\n \"pairs_too_close\": %lld,\n \"enough\": %s,\n", flown.distance, flown.at, flown.i, flown.j, flown.under, enough ? "true" : "false");
    fprintf(out, " \"open\": {\"used\": %s, \"sideways\": %.4f, \"up\": %.4f, \"tried\": %d,\n", opened ? "true" : "false", kx, kz, tried);
    fprintf(out, "          \"start\": [%.4f, %.4f, %.4f], \"goal\": [%.4f, %.4f, %.4f], \"seconds_open\": %.4f, \"seconds_close\": %.4f},\n", ba.cx, ba.cy, ca, bb.cx, bb.cy, cb, t_open, t_close);
    fprintf(out, " \"travel_seconds\": %.4f,\n \"shortest_seconds\": %.4f,\n \"lowest\": %.3f,\n \"highest\": %.3f,\n", T, need, lowest, highest);
    fprintf(out, " \"longest\": {\"xy\": %.3f, \"up\": %.3f, \"down\": %.3f, \"distance\": %.3f},\n", fxy, fup, fdn, far);
    fprintf(out, " \"ms\": {\"assignment\": %.1f, \"check\": %.1f, \"open\": %.1f, \"total\": %.1f},\n", t1 - t0, t2 - t1, t3 - t2, t3 - t0);
    fprintf(out, " \"goal\": [");
    for (int i = 0; i < n; i++) fprintf(out, i ? ",%d" : "%d", S.goal[i]);
    fprintf(out, "]\n}\n");
    fclose(out);
    return 0;
}
