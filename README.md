# bend-simulator
This is a team specific sheet metal brake simulator for the Titan 25 CNC press brake from Langmuir Systems.

Choose **Guided mode** on desktop or mobile to open a full-screen walkthrough page with the 3D view, scrollable instructions and always-visible navigation. It separates tooling/layout changes, clamp-clearance notes, flips, rotations, gauge settings, positioning and simulated bend previews. Gauge and bend settings are reviewed before positioning the part. Previous/Next advances manually; playback does not advance the walkthrough.

Use **Jump to step** to review any bend or setup step. **Back to plan**, Escape or browser Back returns to the editable plan, where Drawing and Setup remain available. Reentering Guided mode resumes the same substep during this visit; selecting a different bend in the plan starts the guide at that bend. Replanning restarts at the current bend so changed settings can be reviewed. Blocked bends stop sequential navigation at their preview; jumping to another step does not verify or complete the skipped setup.

The guide is a simulation aid, not a machine program or confirmation of a safe physical setup. Follow shop procedures and review all warnings.

The bend-planning progress bar estimates the progress of the current search, not time remaining. It accounts for discovered tool choices and cached results; the estimate can pause or jump when checks take different amounts of time. If the planner needs another search (for example, to try split bends or planned tools), the bar starts a new numbered search.
