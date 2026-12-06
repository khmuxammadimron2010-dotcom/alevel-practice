// "Do teachers check every test?" for pages and student code.
//
// The switch itself lives with the marking code (./marking/mode.ts). Pages and lib/student/ are not allowed to import
// anything from the marking folder (that code reads the schemes; a test enforces this), so they ask here instead.
// This file passes on that one yes / no and nothing else.
export { teachersMarkEverything } from "./marking/mode";
