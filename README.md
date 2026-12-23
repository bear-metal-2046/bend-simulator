# bend-simulator
This is a team specific sheet metal brake simulator for the Titan 25 CNC press brake from Langmuir Systems.

The bend-planning progress bar estimates the progress of the current search, not time remaining. It accounts for discovered tool choices and cached results; the estimate can pause or jump when checks take different amounts of time. If the planner needs another search (for example, to try split bends or planned tools), the bar starts a new numbered search.
