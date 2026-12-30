# bend-simulator
This is a team specific sheet metal brake simulator for the Titan 25 CNC press brake from Langmuir Systems.

Choose **Guided mode** on desktop or mobile to open a full-screen walkthrough page with the 3D view, scrollable instructions and always-visible navigation. It separates tooling/layout changes, clamp-clearance notes, flips, rotations, gauge settings, positioning and simulated bend previews. Gauge and bend settings are reviewed before positioning the part. Previous/Next advances manually; playback does not advance the walkthrough.

Only tooling that changes is shown being exchanged. When the same segments need a different layout, the guide slides them along the bed where it can match the segments; otherwise it shows the final placement and a notice.

Setup steps animate automatically: changed tools are exchanged, the part flips and rotates as a rigid body, the gauge and fingers move to their settings, and the part moves into position. After each bend, the punch retracts before the formed part is withdrawn. Use Play to pause/replay an action or drag the action slider to inspect it. Bend strokes still start with Play. Reduced-motion preferences disable automatic setup playback. These handling and tool-change paths are illustrative, not clearance-checked or machine-controlled operations.

Use **Jump to step** to review any bend or setup step. **Back to plan**, Escape or browser Back returns to the editable plan, where Drawing and Setup remain available. Reentering Guided mode resumes the same substep during this visit; selecting a different bend in the plan starts the guide at that bend. Replanning restarts at the current bend so changed settings can be reviewed. Blocked bends stop sequential navigation at their preview; jumping to another step does not verify or complete the skipped setup.

The guide is a simulation aid, not a machine program or confirmation of a safe physical setup. Follow shop procedures and review all warnings.

The 3D brake view identifies punches and dies by name, segment stack and spacing. Callouts follow the tools during exchanges and layout changes; split-block spacing is listed from left to right. Use **Tool names** above the view to show or hide them.

The bend-planning progress bar estimates the progress of the current search, not time remaining. It accounts for discovered tool choices and cached results; the estimate can pause or jump when checks take different amounts of time. If the planner needs another search (for example, to try split bends or planned tools), the bar starts a new numbered search.
