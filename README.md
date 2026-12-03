# Flybit Composer (first draft)

Web composer that builds complete Skybrush Studio drone shows by driving
Blender headless.

## Run

Double-click `Start Flybit Composer.bat` (or `python server.py`) and open
http://localhost:8765. Needs Python 3 and Blender with the Skybrush Studio
add-on enabled. Blender is found automatically; to override, create
`config.json` with `{"blender": "C:\path\to\blender.exe"}`.

Keep this folder on a short path (e.g. `C:\FlybitComposer`): Windows limits
paths to 260 characters.

## Layout

- `server.py` - local web server, shape library, effect preview, export jobs
- `web/` - the composer UI
- `fx/effects_library.py` - all light effects (add new ones here + REGISTRY)
- `blender/build_show.py` - builds the show inside Blender from a spec
- `raghava/` - the Raghava transition planner (C++), its tests, `blender/raghava_bridge.py` hands it to Skybrush;
  the `.skyc` writer; and the Raghava engine (`build.py`, `plan.py`, `engine.py`, `lights.py`, `checks.py`), which builds a show without Blender
- `blender/extract_shapes.py` - imports a .blend: its formations into the library, and the show itself (timing, colours of every frame) into `library/shows/`
- `library/shapes/<drone count>/*.json` - shape library
- `exports/<job>/` - .blend, .skyc, fx .py, flight report, preview data


## The one strict rule: Skybrush plans every movement

The composer never calculates or simulates drone movement. Takeoff, the flight into
the first shape, every transition between formations, the return to home and the
landing are all planned by Skybrush Studio inside Blender, using the same operators an
artist clicks by hand. The composer only supplies the formation points, the hold times
and the lights (colours and effects). The stage shows lights on still drones; the only
moving picture is the flight preview, which is sampled from the finished Blender file.

## Takeoff styles

Click the **Takeoff** block in the timeline to choose how the fleet rises. *Classic* is
the original takeoff: lift off the grid and fly straight into the first shape. Every other
style adds one or more formations right after lift-off (Sky Tower, Pyramid, Vortex, Double
Helix, Globe, Ocean Wave, Starburst, Lotus Bloom, Diamond, Spiral Galaxy, Royal Crown,
Rainbow Gate), each with its own colours that you can change.

How it works, and what is guaranteed:

- `takeoff_styles.py` only produces formation points. Skybrush plans every movement: the
  lift-off, the flight into each takeoff formation and on to your first shape.
- A style re-fits itself to any fleet size (checked from 4 to 5,000 drones). Every
  formation has exactly one point per drone and keeps the chosen spacing (3 m by default);
  the spacing is measured after generation and the formation is scaled up if it falls short.
- Spacing is what keeps the flying safe. In a Skybrush transition all drones move along
  straight lines with the same timing, matched for the least total travel. Two drones then
  never come closer than `a*b / sqrt(a*a + b*b)`, where `a` and `b` are the closest spacings
  of the two formations: 2.12 m for two 3 m formations. For a styled takeoff the hover
  layers of the lift-off use the same spacing, so the first flight is covered too.
- Styles with several formations (Ocean Wave, Lotus Bloom) make the fleet move like a
  wave or open like a flower: Skybrush flies from one formation to the next.
- Every takeoff formation is also in the shape library under **Sky forms**, for use
  anywhere in a show.

New light effects made for takeoff (group *Launch*): Barber pole, Altitude bands, Aurora
and Launch pulse.

To test styles without the web page:

    python tools/test_takeoff.py 300 cylinder lotus wave

builds a small show per style in Blender and prints the closest distance in every part of
the flight.

## New show, launch pad and launch type

**New** (top bar) starts a show: it offers to save the current one, then asks for the
show name, the number of drones and the launch pad (rows, columns, space between drones).
The library then lists only shapes for that drone count: your own shapes, the generated
basic shapes and the sky forms.

The pad decides how the fleet can leave the ground:

- Drones closer together than 1.45 x the safety distance (2.9 m for a 2 m limit): Skybrush
  lifts the fleet into hover layers first. This is the only safe way from a dense pad.
  Measured in Blender, flying straight from a 1 m pad into a formation brought drones
  within 0.16 to 1.31 m of each other, with or without launching in waves.
- Drones at least that far apart: the fleet lifts as a single sheet, and "Straight from
  the floor" becomes available: every drone flies directly from its place on the pad into
  the first formation (measured 2.15 m or more). Note that drones then move sideways below
  the minimum navigation altitude.

Return to home with Skybrush's own planner uses hover layers with the same 1.45 x spacing, so
the flight down from a well-spaced last shape keeps the safety distance (2.12 m measured, was
1.66 m). On a 1 m pad that gives many layers in an uneven pattern (10 for 100 drones).

**Hover layers are a regular pattern of the pad** (`grid_step` in `server.py`). Every k-th
drone of a row and of a column shares a layer, k x k layers in all, 5 m above each other: 4
layers on a 1 m pad for any safety distance from 1 to 2 m, as in a show built by hand in
Skybrush (takeoff at 6, 11, 16, 21 m; return at 10, 15, 20, 25 m). Before, a safety distance of
1.4 m on a 1 m pad put diagonal neighbours into one layer: 2 layers, drones 1.41 m apart. The
number of drones does not change the pattern, only the pad does; tested from 25 to 1000 drones.
The pattern is regular up to 3 x 3 layers; a pad so dense that it needs more (a pitch under a
third of the distance to keep) gets Skybrush's own, uneven but safe, layers.

**With the Raghava planner the landing grid is the takeoff grid.** The fleet returns into the
same hover layers it took off into: the same pattern, the same height between the layers (4
layers on a 1 m pad with a 1.8 m safety distance), and it lands in as many groups. Flying
straight from the last shape into layers that dense is not safe (1.55 m measured on a 100
drone show with a 1.8 m limit). So the planner is asked, exactly as for the flight into a
shape, whether the flight can be flown straight; if not, the last shape opens up, the fleet
flies, and it gathers above the pad a little wider than the layers before it closes into
them. The storyboard then has "Return to home (opens)" and "Return to home (gathers)" before
"Return to home". Measured on that show: 1.81 m on the way home, 2.0 m in the layers, landing
25 s instead of 37 s. The long flight home keeps the pace of the classic return (never quicker
than the limits allow); the descent onto the pad is unchanged. Both builders do this (the
engine in `raghava/plan.py`, the Blender build in `blender/build_show.py`) and give the same
timeline and flight check. A spec without `landing.open` is built as before.

## Create shapes in the composer

**+ Create shape** (library) turns artwork into a shape with exactly as many points as the
show has drones:

- an SVG or an image (PNG, JPG, ...), or a points file (CSV / TXT / JSON, x y z per line),
- text in any installed font, including Gujarati and Hindi,
- a freehand drawing.

Drones are placed on the centre lines, filling the artwork, or on its edges, evenly spread,
and the shape is scaled so the closest two drones are the distance you ask for. It is saved
in `library/shapes/<count>/` under **My shapes**. All of this only prepares formation
points; Blender and Skybrush still build the show.

## Paint groups: colour part of a shape

Select a shape on the timeline, choose **Box** or **Lasso** above the stage and drag over
drones (Shift adds, Alt removes, a click picks one; **Orbit** turns the view again). "New
group from selection" gives those drones their own looks: any effect, colours and layers,
animated effects included. Groups are stored with the scene; "Save groups with this shape"
keeps them in `library/groups.json` so the shape brings them along next time. In the
export a group is an ordinary Skybrush light effect whose custom function returns 0 (a
fully transparent ramp position) for every drone outside the group.

## Placement of generated shapes

Every shape of the reference show lies on a plane leaning 30 degrees toward the audience,
centred about 88 m up. Basic shapes, sky forms, takeoff and landing formations and shapes
made in the creator are placed the same way (`profile.stage` in the configuration), so a
show mixes old and new shapes without jumps. Takeoff and landing formations have their own
"Height in the sky".

## More tools

- **Shape creator**: every installed font, bold on/off, "3D depth" (a second copy behind
  the first joined by ribs, like extruded letters) and "Keep the artwork's colours" (up to
  six colours become paint groups).
- **Shape tools** (scene panel): size, rotate, lean, turn, raise, mirror, or mix with
  another shape; saved as a new shape. **Swap shape** changes a scene's shape and keeps
  its timing and looks.
- **Blackout lift-off** (Takeoff): the fleet climbs unlit and lights up as it leaves the
  hover layers.
- **Landing styles** (Return + Land): any takeoff style played in reverse before the
  return. Two more morphing styles: Phoenix Wings and Heartbeat.
- **Templates** (New show): Diwali, Wedding, Corporate and National day, built from sky
  forms so they fit any fleet size.
- **Music**: "Add music" shows the waveform and beats under the timeline, plays in step
  with the flight preview, snaps shape arrivals to beats or bars (using the timing of the
  last export) and puts the track into the Blender file as a sound strip.
- **Record video** (flight preview): saves the preview with the music as MP4 or WebM, in
  real time.
- **Site plan and flight time** (Show settings): pad, show footprint, safety margin and
  audience on a plan, viewing angles and battery use.

## The Raghava engine: a show built without Blender

Show settings → **Show engine** → *Build the show with the Raghava engine*. Off by default.

With it on, an export (and the planning in the background) does not start Blender or Skybrush
Studio. `raghava/build.py` builds the show from the same spec the Blender build gets:

| step | file | what it does |
|---|---|---|
| plan | `raghava/plan.py` | launch pad, takeoff into hover layers, the flight into every scene (pairing by the Raghava transition planner, formations opened where they are too tight), holds, animated shapes, return to home, landing; the result is a storyboard and the motion data |
| fly | `raghava/engine.py` | where every drone is on every frame, from the motion data |
| light | `raghava/lights.py` | which look plays when, and the colour of every drone on every frame |
| check | `raghava/checks.py` | closest approach (on the samples and between them), speeds, altitude, flight area, the warnings |
| write | `raghava/skyc.py` | the `.skyc`, read back and compared with what was worked out |

It writes what the Blender build writes except the `.blend`: report, preview, `.skyc`, `_fx.py`, and
`_motion.npz` (the motion data: every position can be worked out again from it). `lights.py` and
`checks.py` are used by the Blender build too, so there is one copy of that code, not two.

**The classic takeoff, return and landing are reproduced step by step**: the same hover layers, the
same fixed speeds (1.05 m/s up, 1.18 m/s home, 1 m/s down), the same frame counts, to the frame.
Numbers Blender keeps as 32-bit floats are rounded the same way, because frame counts are rounded
up from them (21 m at 1.05 m/s is 481 frames, not 480).

**Before anything is written the engine is held against its own plan**: whenever a formation
holds, every drone has to stand on its place of that formation. More than a millimetre off and
the build stops with nothing written. The `.skyc` is read back as in the Blender build; a file
that does not read back as the show is deleted.

**If the engine cannot build a show, Blender builds it** and the first warning of the result says
why. Without Blender on the computer the error is shown instead.

It needs Python 3 with numpy (`python -m pip install numpy`), `raghava.exe` and `raghava_skyc.exe`.
The server uses its own Python if that has numpy, else `"engine_python"` from `config.json`, else
the Python that comes with Blender.

### How it was compared with Blender

`raghava/compare_export.py <Blender export> <engine export>` holds two exports of one show against
each other: timeline, flight check, planner records, warnings, every place and colour of the
preview, and the `.skyc` (both files measured against the same samples). Shows compared so far, all
"same show": 200 drones with looks and paint groups; the house limits with a flight area and extra
travel time; 1, 2 and 5 drones; 10 drones launched from the floor; takeoff and landing styles with a
blackout takeoff at 30 fps; 25 and 50 fps; a sky screen with a looping video; looks that react to
music, with Hindi scene names; a show imported from Blender (stored colours, timed flights, animated
shapes); a shape animated in the composer; the 1000-drone Phoenix; and a real 100-drone wedding show
of 13 minutes (the engine's build against the export Blender had made of it: 10 s against 114 s).

What is not identical, and why:

- **Places** agree to the centimetre the preview keeps (measured directly: 0.004 mm). About one
  number in ten thousand lands on the other side of a rounding.
- **Colours** are identical. In two of the shows one light sample of one drone differed by one step
  of 255, which changed that drone's light program by 5 bytes.
- **`.skyc` paths**: which samples a thinned-out path keeps can differ where two are equally good.
  Both files stay within the 5.9 cm allowed of the same samples.
- **Cues** (the time markers in the `.skyc`): Skybrush Studio's exporter loses the markers of a scene
  whose name has letters outside ASCII (a Hindi name, say). The composer's writer did the same
  until 2026-12-02; both builds now keep every marker.
- **A shape that moves while it holds** is given as poses a quarter second apart. Between two poses
  Blender draws its own automatic curve and the engine its own smooth curve through the poses. The
  two differ by millimetres for a slow animation and by up to 3 cm for a fast one (measured on a
  shape turning at 6 m/s). The flight check always measures the curve that is flown.

`raghava/test_engine.py` (no Blender needed) tests the curve evaluation, 28 planned shows from 1 to
150 drones (classic takeoff, return and landing by their rules; speed limits; the planner's closest
approach against the flown positions; same plan twice), the light engine against plain formulas,
the flight check's search for the closest drones against measuring every pair, complete builds read back from their `.skyc`, and two shows that Blender built
(`raghava/golden/`), which the engine has to reproduce.

Known limits: the engine always plans transitions with the Raghava planner (Skybrush Studio Server
and Skybrush's local matcher need Blender). It writes no `.blend`, so the soundtrack is not placed
in a Blender file. The flown curve between two formations is Skybrush Studio's (five points of the
smooth clock); see "Flights are sized to stay inside the acceleration limit" for what that means
for acceleration.

## The show file (.skyc) is written by Raghava

The `.skyc` of an export is written by the composer's own writer: `raghava/skyc.py` packs the
file, `raghava_skyc.exe` (`raghava/skyc_core.cpp`) does the heavy part. It works from plain
numbers (where every drone is four times a second, what colour it has on every frame) and
uses nothing of Skybrush Studio or Blender, so it will keep working when those numbers come
from somewhere else.

- **The file.** A ZIP archive: `show.json` (limits, drones, title, parts of the show),
  `cues.json`, and per drone `trajectory.json` (points in time; the drone flies straight and
  evenly between them) and `lights.json` (byte code: set colour, fade to colour, wait).
  The layout and the byte code are described at the top of the two source files.
- **Fewer points, same flight.** Paths and light programs are reduced with the
  Ramer-Douglas-Peucker method: a sample is dropped only if redrawing without it stays
  within 5 cm (paths) or 4 steps of 255 (colours).
- **Checked against Skybrush's exporter.** On every test show the two writers produce the
  same archive, file by file inside it: 1, 3, 12, 37, 100, 200 and 1000 drones, at 24, 25,
  30 and 50 frames a second. `FLYBIT_SKYC=compare` makes an export write both and compare.
- **Read back after writing.** Every export opens its own file again and measures it against
  the samples: where the file puts each drone at each sampled moment, and what colour its
  byte code gives on each frame. The result is in the export's report and result window. If
  that check fails, or the writer cannot run, the add-on's exporter writes the file and the
  result says so.
- **Its own tests.** `raghava/test_skyc.py` (needs only numpy) compares the C++ core with a
  second implementation of the method written in plain Python, decodes the byte code again,
  and makes sure the read-back check refuses a file that was changed afterwards.

Show settings -> Export lets you switch back to Skybrush Studio's exporter.

**What still comes from Skybrush Studio in Blender** (the next steps, in the order they could
be taken over): the takeoff, return to home and landing; turning the storyboard into motion
(each drone's straight flight on the smooth clock, and animated formations); and working out
the light effects frame by frame. The pairing of drones and places (Raghava planner) and the
show file (this writer) are the composer's own.

## How the export is kept fast

An export steps Blender through the show frame by frame; that, not the planning, is where
the time goes. `blender/build_show.py` therefore:

- **walks the show once.** One pass reads the place and the colour of every drone on every
  frame, and the flight check, the composer's preview and the .skyc file are all made from
  it. (Skybrush's exporter alone would walk the show twice more.)
- **shares the walk** between up to four Blenders that open the saved .blend and each read
  a stretch of the frames (`FLYBIT_WALKERS=1` switches that off).
- **keeps the light effects' Python file loaded.** Skybrush reads and runs it again for
  every effect on every frame.
- **works out each light effect for the whole fleet in one call**, and for a paint group
  only for its own drones (the `<name>__all` functions in the `_fx.py`).
- **leaves out viewport work**: Skybrush's live safety overlay and pyro markers, and the
  redrawing of every drone's material.
- **drops repeated colour samples** before the light programs are simplified.

None of this changes the result: the .skyc of the test shows is the same, file by file
inside the archive, as the one the slow way produces (`FLYBIT_NO_FASTFX=1` gives the slow
way, for comparison). The Blender file is the same as before too: the fast paths exist
only inside the build.

**The flight check does not measure every drone against every other one.** Two drones that are
close are close along every direction, so `raghava/checks.py` sorts the drones along the direction
they are spread widest on and measures only pairs that are near each other in that order; between
two samples it works out the exact closest approach only for pairs that start close enough to
matter. Each pair's distance is worked out by the same operations as before, so the check gives
the same numbers, digit for digit (compared with the plain all-pairs check on shows from 1 to
5000 drones). Both builds use it.

### The flight check measures acceleration

Since 2026-12-02 the flight check (both builds) also measures the hardest acceleration of any
drone: speeding up, braking or turning. It is measured the way the speed is, from the samples of
the check (four a second, the rate the paths are written at): three samples in a row give the
change of speed around the middle one.

- The export's result has a "Top acceleration" tile, the safety panel an "Acceleration" row, the
  safety report (PDF) a row in its table and a chart over time.
- Above the show's acceleration limit by more than 5% there is a warning that names the moment and
  the part of the show, as for speed. Inside the hold of an animated shape it says so: the limit
  governs the flights between shapes, an animation plays as it was made.
- Measured on the test shows: flights between formations reach 47-97% of the limit; the limit is
  passed inside fast animations (the Phoenix: 5.8 m/s² against 2.5).
- Adding the measurement changed no other number of the check.
- The Raghava engine plans in the background with the export's four samples a second, so the
  numbers while editing are the export's. The Blender build plans with two a second and reads a
  little lower there than its export does.

### Flights are sized to stay inside the acceleration limit

The length of a flight between two formations is worked out for a perfectly smooth flight: the
longest distance, the speed limits and the acceleration limit give the seconds, rounded up to whole
seconds. The curve that is then flown is Skybrush Studio's: it is drawn through five points of the
smooth flight, and measured on the samples the paths are written with (four a second) its
acceleration peaks up to 19.9% above what the length was sized for (worked out for flights of 1 to
120 s at 24, 25, 30, 50 and 60 frames a second).

So since 2026-12-02 both builds size a flight for **the acceleration limit divided by 1.2**
(`ACCEL_MARGIN` in `raghava/plan.py`; the Blender build hands Skybrush Studio the same number).

- Only flights whose length the acceleration decides get longer: short flights, or shows with a low
  acceleration limit and high speed limits. Such a flight becomes up to a tenth longer, which after
  rounding is usually one second.
- A flight whose length a speed limit decides stays as it is. With the house limits (2.5 m/s, 2.5
  m/s²) none of the test shows changed, the 13-minute wedding show included.
- Measured on shows where acceleration decides every flight: 106-111% of the limit before, 94-97% now.
- Takeoff, return to home and landing are not touched: they fly at their own fixed speeds.
- A flight whose time is taken from a Blender file ("Flight time from Blender") is flown in that
  time, whatever it needs; the flight check says so if it passes a limit.
- From one frame to the next (24 or more a second) a flight of a second or two can still read up to
  a fifth above the limit; the drones are given the path four times a second.

The server builds one export at a time, and the background planning waits while an export
is running: on a laptop two Blender jobs at once take longer than one after the other. The
export's report lists the seconds of every stage (`timing`).

## Raghava: the composer's own transition planner

Show settings → **Transition planner** → "Plan transitions with Raghava". With the tick on,
the flight from every formation into the next is planned by `raghava/raghava.exe` on this
computer; no server is asked. Skybrush Studio still flies the straight lines in Blender, and
its takeoff, return to home and landing are not touched.

**What it does for every transition**

1. *Pairs the drones with the places* of the next formation so that the sum of the squared
   distances is the smallest possible, and proves it (dual certificate of the assignment
   problem; shortest augmenting paths after Kuhn, Munkres, Jonker and Volgenant).
2. *Works out the closest approach of every two drones exactly.* All drones fly straight
   lines on one clock, so the vector between two drones is itself a straight line and its
   closest point to zero is a closed formula, not a sample.
3. *Opens the formations when they are too tight.* The pairing guarantees that drones
   never come closer than 71 % (1/√2) of their spacing in the formations (Turpin, Michael,
   Kumar: CAPT, 2014). Hover layers 2 m apart can therefore dip to 1.41 m. When the exact
   closest approach is under the wanted distance, the start formation opens up a little,
   the fleet flies, and the goal formation gathers: three straight moves. Opening only
   makes distances larger, so the two short moves are safe by construction, and the
   flight in the middle is checked exactly again. The smallest opening that is enough is
   used, sideways first, because climbing is slow.
4. *Sets the duration* from the speed and acceleration limits, as before.

The wanted distance is your minimum distance, or the spacing of the formations themselves
when they are tighter than that: no planner can keep drones further apart in flight than
they stand in the shapes.

**What you see.** The export's result lists every transition: closest approach, what it
would have been flown straight, whether the formations opened, and the proof. The flight
check of the export (which now also looks *between* its samples) measures the built show
independently; in the tests the two agree to the centimetre.

**Speed.** 1000 drones: 0.6 s per transition; 2000: 3.5 s. Above 2500 drones the pairing is
made by exchanging goals until no exchange helps: that keeps the same 71 % guarantee and
the same exact check, takes under a second for 5000 drones, and came out 0.1 % longer than
the optimum in tests.

**Limits, plainly.** Transitions with a fixed flight time (a show imported from Blender)
are not opened. A formation can only open as far as floor and ceiling allow; if that is not
enough the export says so. The check is of the planned paths: wind, GPS error and the drones'
own controllers are not part of it, so the safety distance still has to carry that margin.

`raghava/build.bat` rebuilds the planner (g++), `python raghava/test_raghava.py` runs its
tests: brute force on small fleets, the proof on larger ones, and a drone-by-drone
simulation of every move.

## Fix speed and acceleration

When the flight check finds a speed or an acceleration over the limits, the safety check
(and the Selection tab of an animated shape) offers **Fix speed and acceleration**. It
changes time only:

- **An animated shape** plays its motion more slowly where it has to, so its hold becomes
  longer. Every drone flies the path it flew, through the same poses in the same order;
  because all drones share one clock, the distance between any two of them at any moment
  is one they already had. This is the time-scaling of a fixed path that robotics uses
  (time-optimal path parameterisation: Bobrow, Dubowsky and Gibson 1985; Pham and Pham
  2018), with the whole formation as the path and a clock that never runs faster than the
  artist set it. The motion is cut into quarter seconds; each piece gets the time its
  fastest drone needs for the speed limits; pieces around a moment of too hard an
  acceleration get more time until none is left; then the result is measured the way the
  flight check measures (four samples a second) and slowed further if anything is over.
  The code is `paceToLimits` in `web/studio4.js`; the scene keeps the result as `pace`
  (the hold it was made for and the time of every quarter second). **Undo** in the
  Selection tab removes it. Setting the hold by hand keeps the pace, so no drone gets
  faster: a shorter hold plays the motion up to that moment and slows the clock to a stop
  over the last two seconds or more (`setPacedHold`), so the drones come to rest on their
  paths; a longer hold lets the shape stand in its last pose.
- **A flight between two shapes** that is over a limit gets more seconds (extra travel
  time, or a longer fixed flight time for a show imported from Blender).

It does not touch takeoff, return and landing (they keep their own speeds), and it cannot
help with altitude or with the distance between drones: those are not a matter of time.
The flight check now also stores the top speeds and the hardest acceleration of every part
of the show (`check.segments`), which is how the composer knows where a limit is passed.

Tried on the large Phoenix (1000 drones) with the house limits: 8.82 m/s and 5.8 m/s²
became 1.91 m/s and 2.26 m/s², the hold went from 64 s to 167 s, the closest distance in
the motion stayed 2.80 m, and the flight check of the whole show passed both rows.

## Signature 3D: Phoenix Rising

`tools/phoenix.py` generates an animated phoenix for any fleet size (made for 1000 drones)
and stores it in the library under "Signature 3D": wings raised in a V, a crest of flame, a
fan of tail feathers with eyes, and drifting embers, with fire colours as paint groups. The
wings beat forward and back, not up and down; the tail sways and the embers circle while
the bird climbs. Run it with a Python that has numpy (the one that runs the composer does):

    python tools/phoenix.py 1000

It makes two figures.

**Phoenix Rising 120 m** (the default; the number is the altitude limit it was made for) is
sized for the house limits, which it reads from the composer's settings. With the limits of
2026-12-02 (1.8 m, 2.5 m/s, 2.5 m/s², 120 m) and 1000 drones it is 88 m wide and 92 m tall,
flies between 15 m and 116 m, and its 60 second motion is three slow wing beats with the
tips at 2.25 m/s and 1.6 m/s². A figure that small is dense, so drones that would be nearer
than 1.45 x the safety distance step apart toward and away from the audience (2.61 m
between any two drones, like every shape the composer makes: the flights to and from it and
the return home keep the safety distance). `--tight` keeps them only 1.07 x the safety
distance apart: sharper feathers, but then the flights to and from it must be planned by
Raghava and it should not be the last shape of the show. Run the generator again after
changing the house limits.

**Phoenix Rising** (`--big`) is the first, large one: 2.8 m between neighbours, 180 m wide
and 206 m tall, reaching 282 m, with wing tips at almost 9 m/s. It needs a show with **Max
altitude** 300 m and a horizontal speed limit of 10 m/s; with the house limits the flight
check marks its speed, acceleration and altitude.

The generator prints the closest distance and the top speeds of the motion;
`examples/phoenix-rising-preview.png` shows four moments of the large one.

## Sky screen: an image or a video on the drones

Every drone a pixel, like a TV in the sky.

- **Sky screen** (button above the library) lays the fleet out in rows and columns: wide
  screen, classic TV, square, banner or tall poster, at the distance between drones you
  set. The screen is saved in My shapes, goes on the timeline as a scene, and asks for the
  image or video it plays.
- **Picture or video on the drones** (card in every scene's panel) does the same for any
  shape: the picture is laid over the shape as the audience sees it, so a video can also
  play inside a heart or a logo. "Fill the shape" crops the picture, "Show all of it" adds
  black bars.
- **Video:** the composer reads one picture per frame of the show (MP4/H.264 and WebM work
  in every browser, up to 2 minutes), sets the hold of the scene to the length of the
  video, and starts the video again if you make the hold longer (or holds its last picture,
  with the tick off). The sound of the video is not taken over: add it as an audio clip.
- **Looks on top:** the looks and paint groups of the scene are switched off when a picture
  is put on; switch one on and it plays over the picture (Screen or Lighten add to it).
- **In the export** the colours go into the Blender file as the "Colors from Blender" light
  effect, the same way the colours of an imported show do (`_lights.npy` and
  `_blender_colors.py` next to the .blend). The colours are stored in
  `library/shows/screens/`.

With a few hundred pixels, bold pictures read best: logos, flags, large letters, faces close
up, simple animation.

## A whole Blender show on the timeline

"Import .blend" reads more than the formations. It also records the show itself, and
offers **Put the whole show on the timeline** when it is done:

- **Scenes and timing.** Every formation of the storyboard that uses the whole fleet
  becomes a scene, in the order of the file. Each scene holds for exactly as many frames
  as in Blender, and each flight between two scenes takes exactly as long as in Blender
  (the scene's **Flight time from Blender** switch; off = Skybrush's fastest safe flight).
  Skybrush still plans every flight; the export's flight check says if a flight time taken
  from the file is too short for the speed limits. Animated formations keep their motion.
- **Colors from Blender.** The import steps through every frame of the file and stores the
  colour Skybrush's light effects give every drone, per place of each formation
  (`library/shows/<show>/`: `show.json` and one PNG per part, a row per frame, a column per
  place). With the tick on, a scene, and the flight into it, wears those colours. The
  export puts them into the new Blender file as one light effect, "Colors from Blender",
  under everything else. That effect reads `<show>_lights.npy` through
  `<show>_blender_colors.py`; keep both next to the .blend, like the `_fx.py`.
- **Composer looks on top.** The looks, paint groups and transition look of an imported
  scene come switched off. Switch one on and it plays over Blender's colours (Normal
  replaces them, Screen and Lighten add to them); untick "Colors from Blender" and only the
  composer's looks play. Show settings has two buttons that set all scenes at once.
- **Takeoff and landing** are flown the composer's way, as always. Their lights can be the
  file's (switch on the Takeoff and Return + Land panels): they are lined up with the
  arrival at the first shape and with the departure from the last one.
- **What does not come across:** the takeoff and landing flights of the file, formations
  that use only part of the fleet, staggered or manual transitions (the flight is planned
  again, inside the same time), yaw and pyro.
- **Light effects with their own Python file.** If the file's light effects load scripts
  that are not on this computer, Skybrush shows those effects without them, and that is
  what the import reads. The import window says so and names the missing files.

A scene keeps Blender's colours through Shape tools and "Make safe" (every drone keeps its
place); swapping the shape for another one drops them. A long show takes a few minutes to
import: several Blenders read the frames side by side.

## Animated shapes

**Imported from Blender.** "Import .blend" samples every formation four times a second
across its hold. A formation that moves (keyframed markers, an animated parent, a
deforming mesh) is stored with its motion and shows a "▶ animated" badge in the library.
Added to a show it plays that motion, stretched over the hold or at its own speed.

**Made in the composer.** Select a shape and press **Animate** in its panel. The window
has the shape's hold as its timeline:

- one-click motions (turntable, pan, rise, grow, fly past, wheel, bow, float, flag, alive),
  fitted to the hold and to the speed limits;
- keyframes for move right / up / away, turn, spin, lean and size. Move the playhead and
  change a value: the keyframe is set there by itself. In the view G moves, R turns and S
  sizes, as in Blender; double-click the timeline to set a keyframe;
- motion effects (float, sway, wave, breathe) that fade in after the drones arrive and out
  before they leave;
- a speed check on the fastest drone, ten times a second: sideways and vertical speed,
  acceleration, closest distance and altitude against the show's limits, with a graph over
  the hold. "Fit to my speed limits" tones the motion down until it is inside them.

**In the export.** The composer sends the motion as poses a quarter second apart
(`web/studio4.js`, `bakeClip`). `build_show.py` sets them as location keyframes on the
formation's markers, the way an artist would in Blender, and the drones follow. Flights
into and out of the shape are still planned by Skybrush, from the first and to the last
pose. Looks of an animated shape are worked out at each drone's home position in the
shape, so colours travel with the shape instead of staying fixed in the sky.

## Animating part of a shape

Every paint group has an **Animate** button. It opens the same Animate window for those
drones only: they turn, move and size about their own centre while the rest of the shape
holds (a waving hand, a flickering flame). A group moves first, then the motion of the
whole shape is applied on top. The speed check covers the whole shape and looks at the
closest distance more often, because a moving part can swing into its neighbours.

## Audio timeline

Under the scene timeline (`web/studio5.js`):

- **Tracks and clips.** "Add audio" (or drop files on the timeline) puts each MP3, WAV,
  OGG, M4A, FLAC or AAC file on a track as a clip with its waveform. Drag a clip to move
  it or to another track, drag its ends to trim, Split (S) cuts it at the playhead,
  Duplicate, Delete. Each clip has start, volume, fade in and fade out; each track has
  mute, solo and volume. Clips snap to the playhead, to other clips and to the parts of
  the show.
- **The show on the same ruler.** The "Show" row draws takeoff, flights, holds and landing
  in seconds: estimated before an export, exact after one of the show as it is now.
- **Transport.** Play / Pause (Space) plays all audible clips in step. With an exact
  schedule it plays the flight preview; before that the stage follows the playhead and
  shows the shape that is holding there. Ctrl + wheel zooms, the wheel scrolls.
- **Helpers.** "End with the show" trims clips that run past the landing and fades them
  out. "Snap shapes to beats / bars" delays shapes so they arrive on the beats of the
  selected clip.
- **Export.** Every clip of every audible track becomes a sound strip in the Blender
  sequencer on the channel of its track, with the same start, trim, volume and fades.
  "Record video" mixes the same tracks into the client video.

## Lights that react to the music

Five looks in the effect group **Music** follow the soundtrack on the audio timeline:

- **Beat pulse**: a flash on every beat (or every n-th) that dies away; the hit can travel
  out from the centre, upward or sideways.
- **Follow the volume**: brightness follows the loudness of the mix, or only its bass.
- **Level meter**: columns of the shape fill from the bottom like an equalizer.
- **Colour per beat**: steps through the colours of the ramp on the beat, wiping across.
- **Bass rings**: every beat launches a ring from the centre; louder bass, brighter ring.

How it works: the composer measures every sound file once (loudness and bass 30 times a
second, and the beats), mixes the audible clips as placed on the timeline (`musicTables`
in `web/studio5.js`) and hands that to the effect code: with each preview request, and
written into the show's `_fx.py` on export (`MUSIC.update(...)`). Effects read it at the
show time of the current frame, so moving a clip moves the lights with it. Without any
audio the looks keep a steady 120 BPM. While the timeline plays, the looks on the stage
run at the playhead, in step with the sound.

## Undo and redo

Ctrl+Z undoes, Ctrl+Y (or Ctrl+Shift+Z) redoes; the two arrow buttons in the top bar do the same.
Every change of the project is a step (up to 150): shapes, looks, paint groups, motion, takeoff and
landing, audio clips, show settings, even starting a new show. Changes that follow each other within
a moment (dragging a slider) count as one step. Text boxes keep their own typing undo. The history
lasts until the page is reloaded.

## Flight preview: the night scene

After an export, the flight preview shows the exported show as a night scene (`web/skyview.js`,
WebGL2): starry sky, far skyline, a field with a 10 m grid and the launch pad, drones as glowing
lamps that light the ground under them. The whole fleet is one draw call, and drone positions are
a smooth curve through the moments Blender exported, so nothing is invented.

- Camera: Audience (eye height, where the crowd stands), Wide shot, From above, Cinematic (slow drift).
  Keys 1 to 4. Drag to look around, scroll to zoom, double-click to return to the audience.
- Full screen (F) presents it to a client; the controls appear when the mouse is at the bottom.
- Record video records exactly this view, with the soundtrack.
- Browsers without WebGL2 fall back to the plain dot view.

### Fly freely, real aircraft, picture quality

- **Fly freely** (camera list, or key 6): the camera moves as in a game. W A S D move, E up, Q down,
  Shift five times faster, drag to look, the wheel moves forward and back. It can go anywhere above
  the ground: between the drones, under them, a hand's width from one.
- **Look at one drone**: click a drone (a ring marks it, a small card shows its number, height,
  speed and light colour), then press **Z**. The camera flies to it and stays with it while the show
  plays. Drag turns around it (also from below), the wheel zooms from 22 cm outward, a click on
  another drone goes there, Esc returns to the camera used before. In this view the aircraft is lit
  by a soft work light and drawn at High quality at least, whatever the Quality and Drones settings
  say; the lens is longer so the aircraft is not distorted. The ring and the card are not recorded
  in videos. (`SKY.pick`, `SKY.focus`, `SKY.unfocus`, `SKY.spot` in `web/skyview.js`.)
- **Drones: on / off** (button next to the camera list). On: a drone that is large enough on screen
  is drawn as the aircraft it is; farther away it stays a point of light. Off: every drone is a point
  of light. The aircraft is the composer's own generic quadcopter of the 250 g class (18 cm motor to
  motor): body, battery, GPS puck, antennas, arms, motors, spinning propellers, legs and the show
  lamp underneath, which lights its own airframe. It is not a model of any product, and it is not
  your real drone: replace `aircraft()` in `web/skyview.js` to show your own airframe.
  It leans the way its acceleration and speed say (at most 28 degrees); on the ground the propellers stand still.
- **Quality**: Low (points of light only, three quarters resolution), Medium (up to 300 aircraft),
  High (4x anti-aliasing, up to 1500), Very high (anti-aliasing, bloom, up to 6000, full retina
  resolution). Auto picks by the name of the graphics card and steps down one level when the
  picture stays under 24 frames a second. The choice and the Drones switch are remembered per browser.
- How it is drawn: instanced meshes in two detail levels (one draw call each), chosen per drone by
  its size on screen and culled to the view; propellers as transparent discs after everything solid;
  the lamp glare is depth-tested so an airframe in front hides it; bloom is a quarter-size blur of
  what is bright. No library is used.
- The preview only reads the exported flight. Nothing here changes the show file.

## About window

Click the Flybit Composer name in the top bar. Version, build and company details live in `APP` at the top of `web/about.js`; the logo files are `web/flybit-logo-light.png` (white lettering, for dark backgrounds) and `web/flybit-logo.png` (as supplied).

## Safety first

**Make safe** (`safety.py`, `web/studio6.js`). A shape whose drones stand closer than the minimum distance
shows a red banner in the inspector with a Make safe button. Three ways are worked out and measured:
keep the size (only crowded drones move), balanced, or enlarge the whole shape (design identical).
The dialog draws before and after and says how many drones move and how far; the one that changes
the design least is recommended. The result is a new shape in the library ("<name> safe"); the
original is never changed, and looks, paint groups, motion and timing of the scene stay as they are.
Animated shapes are enlarged as a whole, their motion with them, sized for the tightest pose.

Two levels: *safe while holding* (the minimum distance, 2 m) and *safe in flight too* (1.45 x, 2.9 m).
Between two shapes drones cross paths and come closer than in either shape (down to a*b/sqrt(a^2+b^2));
with 2.9 m in both shapes the flight keeps 2 m. "Flight-safe takeoff layers" (Show settings) does the
same for the hover layers of the classic takeoff; it is off by default, which leaves the classic takeoff as it was.

**Flight area** (Show settings). A box centred on the launch pad that no drone may leave. Shapes are
tested at once; the whole flight is tested by the flight check. It is drawn on the ground of the
flight preview and in the safety report.

**Safety report**. Every export writes `<show>_safety_report.pdf` (`report_pdf.py`, a small vector PDF
writer, no extra library): verdict, key figures, every limit against the measured value, the flight
envelope to scale from the front and from above, charts over time, every part of the show with its
closest approach, the formations, remarks, method and a sign-off block. Client, venue, date and names
come from Show settings > Safety report.

## Real flight times while you edit

After each change the composer asks Blender to plan the show in the background (`/api/plan`, the
builder with `export.plan_only`): the same Skybrush planning as an export (takeoff, every transition,
return, landing) plus the flight check, but no lights and no files. About 10 to 20 s for 100 drones.
A newer change cancels a plan that is still running; results are cached.

- The timeline shows real times ("real times, planned by Skybrush") instead of guesses.
- When only a hold or extra travel time changes, the planned flights are kept and the timeline follows at once.
- The chip in the top bar shows the state of the flight check; click it for the details.
- The inspector of a shape shows the planned flight into it and its closest approach.
- Switch it off in Show settings > Safety report if the computer is busy.

## Venue preview

Show settings → **Venue preview** places the show in the real location.

- **Photo from the audience.** Take a photo from where the audience will stand, looking at the launch pad. Choose it, then **Line up**: drag the horizon line onto the far edge of the ground, set the distance to the launch pad and the lens the photo was taken with. The blue frame is the space the show fills, to scale (taken from Skybrush's plan when there is one); the yellow outline is the launch pad.
- **In the flight preview** the camera "At the venue" (key 5) stands where the photo was taken. It can look up and zoom, the photo stays locked to the world, and the sky continues above the photo, because a show is usually taller than a photo. "Turn the photo into night" darkens a daytime photo. "Guides" draws a 10 m grid, the pad and the flight area for checking the line-up.
- **Map of the site.** A map or satellite screenshot lies on the ground of the preview, to scale: set its width in metres, turn and move it. A ring marks where the audience stands.

Pictures are stored in `library/venues`. Nothing about the flight changes: the preview still plays exactly what Skybrush planned.

## Client review links

**Client review** (top bar) turns an export into a link for the client.

- The link opens a page with your logo that plays the exported show (at the venue, with the music), on a computer or phone.
- The client comments at moments of the show, and presses **Approve this show** or **Request changes** with their name.
- The composer shows a badge for new comments; the Client review window lists every link with its status, the comments (click a time to jump there in the flight preview) and a box to answer.
- A link is a frozen copy of the export (`shares/<link id>`): later edits do not change what the client approved. Delete a link to stop it working.

Who can open a link:

- **This computer** always (`http://localhost:8765/r/…`).
- **Your network**: switch on "Who can open the links". A second, review-only server starts on port 8766 for other devices on the same Wi-Fi or office network. It serves the review pages and nothing else of the composer. Windows may ask once to allow Python through the firewall.
- **The internet**: the review port must be reachable from outside, through a tunnel service or your own domain pointing at port 8766. Enter that address as "Public address" and links are made with it. The computer must stay on with the composer running.

## Animated 3D models

Library → **3D model** turns an animated 3D model into a drone animation that is safe to fly.

- **Files:** GLB (glTF), FBX, Alembic (.abc), USD, OBJ or .blend. A rigged character, an animal, a turning logo, a baked cloth or fluid simulation: anything with a surface. A file with several animations lets you choose one. A model that does not move becomes a standing 3D shape.
- **How it works:** Blender opens the model and follows 3,000 points of its surface through the motion; each point is fixed to a spot on the model's skin. Your fleet takes its places among those points, chosen so that the drones stay far apart in several poses at once.
- **Made safe:** wherever two drones would come closer than your minimum distance (an arm passing in front of the body), they are moved apart, toward or away from the audience first, where it is hardly seen. The motion is then slowed until no drone is faster than your speed and acceleration limits, and it starts and ends at rest. Everything shown in the window (closest drones, top speeds, size, duration) is measured on the exact poses that will fly.
- **Settings:** where the drones sit (all around, the side facing the audience, mostly the outline), height of the figure, turn, depth, lean toward the audience, speed, how many times it plays, keep it in place.
- **Result:** an animated shape in My shapes, like the animated shapes imported from a .blend. Its motion plays during the hold of the scene; the flights to and from it are planned by Skybrush as always, and the export's flight check covers it.

Worth knowing: a big figure plays slowly. A drone may climb at 2.2 m/s, so a dancer 60 m tall raises an arm ten or more times slower than a person does. A smaller figure, or a model with gentler motion, plays faster. The colours and materials of the model are not used; paint the shape with looks and paint groups as usual.

Models are stored in `library/models`.

## Wedding 3D shape collection

Ten three-dimensional wedding figures for 200 drones, under the **Wedding 3D** chip of the shape library: Wedding Rings, Heart of Love, Diamond, Wedding Cake, Kalash, Mandap, Lotus, Wedding Bells, Rose and Royal Crown. Drones are 3 m apart, every figure comes with its colours as paint groups and with one slow full turn (switch "Imported animation" off in the scene for a still figure).

They are made by `tools/wedding_shapes.py`, which draws each figure as lines in space and spreads the drones evenly along them. For another fleet size run `python tools/wedding_shapes.py 300` (figures grow with the fleet); `--preview picture.png` draws them without storing anything.

## Environments and exact location in the client preview

**Environment samples.** Eight night scenes are built in (open ground, city skyline, beach, heritage palace, lakeside, mountain valley, desert dunes, wedding lawn). They are painted by the browser (`web/environments.js`), so nothing is downloaded. In Show settings → Venue preview, click one to see your show in it and tick the ones your client may switch between. The review link shows them as a row of pictures under the player, next to your own venue photo, the real location and the plain night sky.

**Exact location.** Paste the coordinates of the launch pad as Google Maps gives them (`23.0225, 72.5714`, a full Google Maps link, or degrees-minutes-seconds). The composer downloads a satellite picture of 700 m around it once and lays it on the ground of the preview, to scale. Add the coordinates of the audience and the distance and the direction of view are set as well. The client sees it as "Real location", with the coordinates and an "Open in Google Maps" link.

The satellite picture comes from Esri World Imagery; the coordinates are sent to that service (as map tile numbers) when you press the button, and to nobody else. Another tile service can be set with the environment variables `FLYBIT_MAP_TILES` (a URL with `{z}`, `{x}`, `{y}`) and `FLYBIT_MAP_CREDIT`. Check the imagery provider's licence before selling the composer with it switched on.

## Live safety while editing

A list on the stage (bottom left) shows every problem of the show as it is right now. The shapes and flights it names carry a red or amber mark on the timeline, and the chip in the top bar counts the problems. Click a row to go to the shape or flight; where the composer can repair it, the row has a button (Make safe, Fix speed, Airspace).

What it looks at:

- Each shape on its own, at once in the browser: spacing against your minimum, how close two drones come during its motion, highest and lowest point against your altitude limit and lowest flying height, the flight area, and the speed of its motion.
- The flights between the shapes, as soon as the background plan is ready: closest distance and speed of every flight, the altitude and flight area of the whole flight.
- The audience line of the airspace plan, when the show box is switched on.

Limits: a moving shape is measured on up to 24 poses of its motion, so a very short excursion between two poses can be missed; the flight check of the export measures every sample and stays the authority. Flights are only known after the background plan has finished. The code is `web/studio12.js`. It reads the show and never changes it.

## Airspace designer

Safety check → Airspace… (also in Show settings, on the flight area card). One window with a top view and a side view:

- **Show box**: the space the show may use. Drag its edges in the picture or use the sliders; "Fit to this show" sizes it to the shapes, their motion and, when known, the planned flight. Switched on, it is the flight area that the flight check and the safety report test.
- **Hard fence**: the box plus a buffer on every side and on top. This is where the ground station should cut the motors.
- **Keep-out zone on the ground**: how far a drone can still come after it left the box. It flies on at its top speed until the motors are cut, then falls from the top of the hard fence with the wind behind it, keeping its sideways speed (drag only lengthens the fall here, so the distance is on the safe side). The position error and a minimum distance set by your authority are added.
- **Audience**: its distance and width. The window, the live safety list and the printed plan say when it stands inside the keep-out zone.

"Print airspace plan" opens a page with both pictures, the distances and the corners of the hard fence in metres from the pad (and as GPS points when the pad and audience coordinates are set in Venue preview). Save it as PDF from the print window.

The starting values (top speed 10 m/s, wind 5 m/s, falling speed 18 m/s, motors cut after 1 s, buffer 10 m, position error 1.5 m) are typical for small show drones. They are not measured on your aircraft: replace them with your drone's figures. It is a planning aid, not a permit; the distances your aviation authority asks for come first. The code is the first half of `web/studio11.js`.

## Failure rehearsal

Safety check → Rehearse failures… (needs an exported show). One drone at a time stops doing its part, at every moment of the show, while all the others fly on as planned. Four cases:

- **It stops and hovers** for a time you set.
- **It lands where it is**, straight down at a speed you set.
- **It loses power and falls**, with gravity and air drag. This also gives where on the ground a falling drone can come down, drawn in the airspace window.
- **It runs late or early** by a time you set and by twice that.

The result gives, for each case, the share of failures that end with another drone flying into the failed one, a chart over the show, the part of the show where most of them happen, and the failures that leave the least time, each with a Show button that opens the flight preview at that moment with the drone selected. It also says how far a drone may be off its place before two touch.

How it works: `web/rehearse.js` runs in a background worker on the positions of the export (the same ones the flight preview plays). Drones move in straight lines between the samples; the closest approach inside each step is worked out exactly. Shows above a few hundred drones are tested every 2 seconds instead of every second (the window says which). 1000 drones take about 20 seconds.

What it does not know: your drone's own failsafe (set the cases to what your drones really do), gusts, several drones failing at once, and that the other drones do not avoid anything. A hovering drone in the path of a later formation is normal in a dense show: read the result as a map of where the show has no margin, not as a forecast.

Tests: `node tools/test_rehearse.js` (a five-drone flight whose answers are worked out by hand, the same flight sampled twice as often, and a random swarm compared with a search over every pair).
