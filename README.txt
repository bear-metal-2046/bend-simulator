Bear Metal 2046 Bend Simulator - Release V1.0 (December 13, 2026)

VERSION
V1.0 is the first release the team shares with others. It includes the back gauge lower finger set 0.010" above the die
top when it sits over the die (R 0.385" for that case). The version shows in small grey text after the title in the header.
When you make a new release, change the label in index.html (search for "V1.0") and add a line here.
  V1.0  2026-12-13  First shared release.

SELF-HOSTING
1. Unzip this folder anywhere.
2. Serve it with any static web server, for example:  python3 -m http.server 8000
3. Open http://localhost:8000
Opening index.html straight from disk (file://) will not work: browsers block the CAD kernel (WebAssembly) and modules there.
STEP files are read inside the browser and never uploaded anywhere.

DRAWINGS
The Drawing tab makes a flat-pattern bend drawing of the loaded part (letter landscape): front view of the flat with the bend lines
(location from the free edge to 3 decimals, bend width, UP/DOWN and the machine angle), the flat side view with thickness,
an isometric view of the folded part and folded side/top views with outside flange lengths. Download it as PDF or SVG.
Title block fields (team, season, material, drawing name) are editable. The PDF writer is built in (no extra libraries).

DEFAULT PART
The simulator opens samples/AB_Pivot_FrontBackPlate.stp when it starts. The "Sample parts" menu in the header lists every
file in the SAMPLES list near the bottom of app.js (all kept in the samples/ folder); the first entry is the one that opens at
start. To add or change samples, put the STEP file in samples/ and edit that list.

REALISTIC VIEW
The Realistic button uses three.js add-ons kept in addons/ (MIT licence, see addons/LICENSE-three.txt): a studio
environment for reflections, soft shadows and ambient occlusion. Turn it off on slow computers.

BACK GAUGE AXES (matches BendCut, https://9thaxis.com/bendcut/)
X = die centre to the gauge's lower edge (sets the flange length). R = finger height, 0 = top of the lower finger level with the die top.
Lower-edge bends: R centres the sheet on the lower finger ((finger depth + thickness) / 2, e.g. 0.219" for 0.0625" sheet). When X is
less than half the die width the finger sits over the die instead, 0.010" above the die top (R = finger depth + 0.010", 0.385"). Side-to-side finger positions are by eye.

MACHINE FRAME (from the team's T-SlotBase.stp)
The collision check now includes the 1" bed plate under the T-slot base (9.25" deep) and the two 1" side
frames. The frames stand 29.1" apart (inside faces), centred on the tool stack, behind the die. Their
C-shaped throat is 5.43" deep behind the die centre. A part wider than 29.1" with a flange that points
back past the throat is reported as hitting "the machine side frame".

WHAT THE COLLISION CHECK COVERS
Every point of the part is checked at every 5% of the stroke against: the die and the punch stacks, the punch
holder (mount bar and clamp plates), the punch clamp handles (or their button head screws when the handles are
off), the die clamp bolt heads on the front of the T-slot base, the T-slot base, the bed plate under it, the two
side frames, and the back gauge fingers and the gauge bar behind them. A back gauge hit does not block a bend:
the step card gives a gauge move instead.

3D VIEW
The 3D view always shows the part at the brake, forming. The Part/Brake, Form/Unfold and Side/3D buttons
were removed: step back with the play bar's back button to see a bend undone. The header shows the name
of the open file.

BEND ORDER
The Steps tab suggests an order (fewest tool changes and pieces). Use the up/down arrows on a step to set your own
order; it is saved per part name in this browser, and tools and back gauge are re-planned for it. Orders the team has
proven on the brake can be built in: add them to PROVEN_ORDERS near the top of recompute() in app.js
(key = file name without extension, lower case; n = number of bends; order = bend numbers minus 1, in order).
The planner also avoids orders where the back gauge would touch a sloped flange (one left at an angle by an earlier
bend that is not 90 degrees): the finger then meets an edge of a slanted face and the flange length comes out wrong.
When no order avoids it, the step card says so, so the operator can measure that flange after the bend.

PUNCHES (Langmuir, profiles from the team's CAD, Dec 2026)
30 deg Narrow Acute: standard for 0.040", 0.0625" and 0.125" 5052 (pieces 1, 1, 2, 2, 4, 8, 16; the dies have one 1").
85 deg Extreme Gooseneck: used automatically only when the acute punch cannot clear (same 0.039" tip radius).
88 deg Gooseneck: when picked in the Punch list, and automatically as the fallback for heavy-radius parts (then the 85 deg extreme gooseneck if the 88 cannot clear either).  35 deg Heavy Duty: used automatically, and only, for parts
drawn with a 0.125" inside radius (third-party / FRC field parts; files named GE-xxxxx with 0.125" sheet count too).  Goosenecks and the heavy duty have one each of
1, 2, 4, 8, 16" (Setup > Pieces on hand).  Goosenecks can go in either way round: for each bend the planner picks the way that keeps flanges bent earlier off the back gauge (Setup can fix one direction).

TOOL LIBRARY (Setup tab)
Every punch and die lists the pieces on hand, any length in 0.25" steps (e.g. 2" pieces machined to 1.25/1.5/1.75").
A stack can only use lengths that BOTH the punch and the die have. Edit names, tip angle/radius, V opening and, for punches,
when each one is used. "Add a punch/die from a STEP file" reads a STEP of one tool piece (any length; only its end profile
is used). Changes are saved in that browser. To give everyone the same library: Setup > Download tools.json, then upload
tools.json next to index.html on the website. Browsers load it on start unless they have newer edits of their own.
(The zip does not include a tools.json, so uploading a new version of the trainer never overwrites your library.)

DXF AND FLAT STEP (Drawing tab)
Download DXF: the flat pattern only, full size, inches, seen from the A side. Layers: CUT (outline and holes; round holes
are circles), BEND_UP (blue) and BEND_DOWN (red) centre lines - hide or delete the bend layers if your cutter would cut them.
Download flat STEP: the unfolded part as a 3D solid in millimetres, A side on top (+Z), round holes as true cylinders.

DESIGN RULES (what the team has decided; keep these when changing the code)
Material: 5052 aluminium, K 0.43. 0.040" and 0.0625" sheet: 0.039" inside radius. 0.125" sheet: 0.080" inside radius.
FIRST field parts (files named GE-xxxxx, 0.125" sheet): 0.125" inside radius, 35 deg heavy duty punch by default; if any bend
needs a gooseneck, the same gooseneck is used for every bend. Never suggest design changes for field parts.
Back gauge: fingers stay clear (about 0.050") of a flange that will swing up; register on a wide straight edge with two
fingers rather than a narrow tab; on rounded tabs, centre the fingers on the tabs. If a long part would hit the punch clamp
handles, the operator swaps to 1/4-20 button head cap screws for that bend.
Drawing: each bend line is dimensioned from the edge the back gauge touches (to the tip of a rounded tab). Bend locations
3 decimals, bend widths 2 decimals, with equal features always rounding the same. Flanges bent in one stroke get a
TOTAL BEND WIDTH box. Only views an operator can measure with calipers.
Screen: show only critical info. The simulator still computes force, punch depth, blank size and so on; they are just
not shown.
