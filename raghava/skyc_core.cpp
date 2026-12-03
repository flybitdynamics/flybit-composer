// Raghava .skyc core - Flybit Composer
//
// The heavy part of writing a Skybrush Compiled show file (.skyc), for every drone:
//   1. the flight path, sampled a few times a second, is reduced to the points
//      that are needed to redraw it within a tolerance (5 cm by default);
//   2. the light program, sampled on every frame, is reduced the same way
//      (4 steps of 255 per colour channel by default);
//   3. the light program is encoded as the byte code the drones play.
// raghava/skyc.py packs the result into the file.
//
// THE REDUCTION is the Ramer-Douglas-Peucker method in the exact form the .skyc
// writer of the Skybrush Studio add-on on this computer uses it, so that both
// produce the same file:
//   - stretches in which nothing changes are kept by their two ends only;
//   - in every other stretch the sample that lies farthest from the straight
//     line between the two ends (the line in TIME: where the drone, or the
//     colour, would be at that moment if it went evenly from one end to the
//     other) is kept if it is farther than the tolerance, and the two halves
//     are treated the same way.
// So between two kept points a drone that flies evenly is never more than the
// tolerance away from where it was sampled.
//
// THE BYTE CODE (one program per drone):
//   04 r g b <ticks>   set the colour, wait        08 r g b <ticks>   fade to the colour over that time
//   02 <ticks>         wait                         00                 end
// A tick is 1/50 s; <ticks> is an unsigned LEB128 number. Durations are differences
// of absolute tick positions, so rounding does not add up over a long show.
//
// build:  g++ -O3 -std=c++14 -march=core2 -mfpmath=sse -static -o raghava_skyc.exe skyc_core.cpp
// use:    raghava_skyc.exe <request.bin> <answer.bin>

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <vector>

#pragma pack(push, 1)
struct Header {
    char magic[8];            // "RSKY1"
    int32_t drones, path_samples, light_samples, reserved;
    double path_eps;          // metres
    double light_eps;         // steps of 255
    double shift;             // added to every time before it is written (the show starts at 0)
};
#pragma pack(pop)

// ------------------------------------------------------------------ reduction
// eq[i]: sample i and sample i+1 are the same. dist(a, b, out): distance of every
// sample a..b from the line a-b. Returns the indices that are kept, in order.
template <class Eq, class Dist>
static void reduce(int n, double eps, Eq eq, Dist dist, std::vector<int>& kept) {
    kept.clear();
    if (n < 2) { for (int i = 0; i < n; i++) kept.push_back(i); return; }
    std::vector<char> same(n - 1), keep(n, 0);
    for (int i = 0; i + 1 < n; i++) same[i] = eq(i, i + 1) ? 1 : 0;
    keep[0] = keep[n - 1] = 1;
    for (int i = 0; i + 2 < n; i++) if (same[i] != same[i + 1]) keep[i + 1] = 1;

    std::vector<double> d;
    struct Item { int a, b; bool emit; };
    std::vector<Item> stack;
    int start = -1;
    for (int end = 0; end < n; end++) {
        if (!keep[end]) continue;
        if (start < 0) { start = end; continue; }
        if (kept.empty()) kept.push_back(start);
        if (!same[start]) {
            if (eps > 0) {
                // the recursion "left half, the point, right half", unrolled
                stack.clear();
                stack.push_back({start, end, false});
                while (!stack.empty()) {
                    Item it = stack.back(); stack.pop_back();
                    if (it.emit) { kept.push_back(it.a); continue; }
                    if (it.b - it.a < 2) continue;
                    d.resize(it.b - it.a + 1);
                    dist(it.a, it.b, d.data());
                    int best = 0; double dmax = d[0];
                    for (int k = 1; k <= it.b - it.a; k++) if (d[k] > dmax) { dmax = d[k]; best = k; }     // the first of the largest
                    if (dmax <= eps) continue;
                    const int mid = it.a + best;
                    stack.push_back({mid, it.b, false});
                    stack.push_back({mid, 0, true});
                    stack.push_back({it.a, mid, false});
                }
            } else {
                for (int k = start + 1; k < end - 1; k++) kept.push_back(k);
            }
        }
        kept.push_back(end);
        start = end;
    }
}

// ------------------------------------------------------------------ byte code
static void varuint(std::vector<uint8_t>& out, long long v) {
    while (true) {
        uint8_t b = v & 0x7F; v >>= 7;
        if (v) out.push_back(b | 0x80); else { out.push_back(b); break; }
    }
}

static inline long long ticks(double t) {
    double r = std::nearbyint(t * 50.0);        // to the nearest tick, halves to the even one
    return r < 0 ? 0 : (long long)r;
}

int main(int argc, char** argv) {
    if (argc < 3) { fprintf(stderr, "usage: raghava_skyc <request.bin> <answer.bin>\n"); return 2; }
    FILE* in = fopen(argv[1], "rb");
    if (!in) { fprintf(stderr, "cannot open %s\n", argv[1]); return 2; }
    Header h;
    if (fread(&h, sizeof(h), 1, in) != 1 || strncmp(h.magic, "RSKY1", 5) != 0) { fprintf(stderr, "bad request\n"); return 2; }
    const int N = h.drones, T = h.path_samples, F = h.light_samples;
    if (N < 1 || N > 100000 || T < 1 || F < 0) { fprintf(stderr, "bad sizes\n"); return 2; }
    std::vector<double> tp(T), tl(F > 0 ? F : 1);
    std::vector<float> pos((size_t)T * N * 3);
    std::vector<uint8_t> col((size_t)(F > 0 ? F : 1) * N * 3);
    bool ok = fread(tp.data(), sizeof(double), T, in) == (size_t)T;
    if (F > 0) ok = ok && fread(tl.data(), sizeof(double), F, in) == (size_t)F;
    ok = ok && fread(pos.data(), sizeof(float), pos.size(), in) == pos.size();
    if (F > 0) ok = ok && fread(col.data(), 1, (size_t)F * N * 3, in) == (size_t)F * N * 3;
    fclose(in);
    if (!ok) { fprintf(stderr, "short request\n"); return 2; }

    FILE* out = fopen(argv[2], "wb");
    if (!out) { fprintf(stderr, "cannot write %s\n", argv[2]); return 2; }
    std::vector<int> kept;
    std::vector<uint8_t> code;
    std::vector<double> x(T), y(T), z(T);
    std::vector<int> r(F > 0 ? F : 1), g(F > 0 ? F : 1), b(F > 0 ? F : 1);
    for (int dn = 0; dn < N; dn++) {
        // ---- the path
        for (int k = 0; k < T; k++) { const float* p = &pos[((size_t)k * N + dn) * 3]; x[k] = p[0]; y[k] = p[1]; z[k] = p[2]; }
        if (T < 3) { kept.clear(); for (int k = 0; k < T; k++) kept.push_back(k); }
        else reduce(T, h.path_eps,
            [&](int i, int j) { return std::fabs(x[i] - x[j]) <= 0.001 && std::fabs(y[i] - y[j]) <= 0.001 && std::fabs(z[i] - z[j]) <= 0.001; },
            [&](int a, int e, double* d) {
                const double dt = tp[e] - tp[a];
                for (int k = a; k <= e; k++) {
                    if (dt <= 0) { d[k - a] = 0.0; continue; }
                    const double ratio = (tp[k] - tp[a]) / dt;
                    const double ix = x[a] + ratio * (x[e] - x[a]), iy = y[a] + ratio * (y[e] - y[a]), iz = z[a] + ratio * (z[e] - z[a]);
                    const double dx = x[k] - ix, dy = y[k] - iy, dz = z[k] - iz;
                    d[k - a] = std::sqrt(dx * dx + dy * dy + dz * dz);
                }
            }, kept);
        int32_t count = (int32_t)kept.size();
        fwrite(&count, 4, 1, out);
        fwrite(kept.data(), 4, kept.size(), out);
        const double end_time = tp[T - 1] + h.shift;

        // ---- the lights
        code.clear();
        if (F > 0) {
            for (int k = 0; k < F; k++) { const uint8_t* c = &col[((size_t)k * N + dn) * 3]; r[k] = c[0]; g[k] = c[1]; b[k] = c[2]; }
            reduce(F, h.light_eps,
                [&](int i, int j) { return r[i] == r[j] && g[i] == g[j] && b[i] == b[j]; },
                [&](int a, int e, double* d) {
                    const double span = tl[e] - tl[a];
                    for (int k = a; k <= e; k++) {
                        const double ratio = span > 0 ? (tl[k] - tl[a]) / span : 0.5;
                        const double ir = r[a] + ratio * (r[e] - r[a]), ig = g[a] + ratio * (g[e] - g[a]), ib = b[a] + ratio * (b[e] - b[a]);
                        double m = std::fabs(ir - r[k]);
                        const double m2 = std::fabs(ig - g[k]), m3 = std::fabs(ib - b[k]);
                        if (m2 > m) m = m2;
                        if (m3 > m) m = m3;
                        d[k - a] = m;
                    }
                }, kept);
        } else kept.clear();
        if (kept.empty()) code.push_back(0x00);
        else if (kept.size() == 1) {
            const int k = kept[0];
            code.push_back(0x04); code.push_back((uint8_t)r[k]); code.push_back((uint8_t)g[k]); code.push_back((uint8_t)b[k]);
            varuint(code, ticks(end_time));
            code.push_back(0x00);
        } else {
            int k = kept[0];
            int lr = r[k], lg = g[k], lb = b[k];
            code.push_back(0x04); code.push_back((uint8_t)lr); code.push_back((uint8_t)lg); code.push_back((uint8_t)lb);
            long long before = ticks(tl[k] + h.shift);
            varuint(code, before);
            for (size_t q = 1; q < kept.size(); q++) {
                k = kept[q];
                const long long now = ticks(tl[k] + h.shift);
                long long duration = now - before; if (duration < 0) duration = 0;
                before = now;
                if (r[k] == lr && g[k] == lg && b[k] == lb) {
                    if (duration > 0) { code.push_back(0x02); varuint(code, duration); }
                } else {
                    code.push_back(0x08); code.push_back((uint8_t)r[k]); code.push_back((uint8_t)g[k]); code.push_back((uint8_t)b[k]);
                    varuint(code, duration);
                    lr = r[k]; lg = g[k]; lb = b[k];
                }
            }
            double hold = std::nearbyint((end_time - (tl[kept.back()] + h.shift)) * 50.0);
            if (hold > 0) { code.push_back(0x02); varuint(code, (long long)hold); }
            code.push_back(0x00);
        }
        int32_t len = (int32_t)code.size();
        fwrite(&len, 4, 1, out);
        fwrite(code.data(), 1, code.size(), out);
    }
    fclose(out);
    return 0;
}
