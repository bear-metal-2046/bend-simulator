# bend-simulator
This is a team specific sheet metal brake simulator for the Titan 25 CNC press brake from Langmuir Systems.

Choose **Guided mode** on desktop or mobile to walk through the current bend plan. It separates tooling/layout changes, clamp-clearance notes, flips, rotations, gauge settings, positioning and simulated bend previews. Gauge and bend settings are reviewed before positioning the part. Back/Next advances manually; playback does not advance the walkthrough. **Edit / full plan** returns to the existing editable cards, and Drawing and Setup remain available. Replanning restarts the guide at the current bend so changed settings can be reviewed. Blocked bends cannot be advanced past their preview.

The guide is a simulation aid, not a machine program or confirmation of a safe physical setup. Follow shop procedures and review all warnings.

The bend-planning progress bar estimates the progress of the current search, not time remaining. It accounts for discovered tool choices and cached results; the estimate can pause or jump when checks take different amounts of time. If the planner needs another search (for example, to try split bends or planned tools), the bar starts a new numbered search.
