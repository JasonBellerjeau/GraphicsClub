Project 3: Graphics - BLINK

Levels 0 to 2 are a textured model viewer: it loads a triangle mesh from an OBJ file and draws it with WebGL2. You can orbit, pan and zoom with the mouse, and use the level controls to explore Phong lighting and editable light, material, and texture settings.

Levels 3 and up are a music visualizer (see Levels 3 to 5 below).

Running it

Browsers block pages opened as file:// from loading other files, so you need a local web server. From this folder, run one of these:

sh
python3 -m http.server 8000      # then open http://localhost:8000
npx http-server -c-1 -p 8000     # needs Node; -c-1 turns off caching
npm start                        # same as the npx line

You can also use your editor's built-in server (WebStorm: right-click index.html → Open In → Browser; VS Code: the Live Server extension).

After editing a shader, reload the page. If changes don't show up, do a hard reload (Cmd+Shift+R / Ctrl+Shift+R).

Controls
Input	Action
Left-drag	Orbit around the model
Right-drag or Shift-drag	Pan
Mouse wheel	Zoom
R or Reset view	Back to the starting view
Model dropdown	Switch between Spot and the tuna
Tuna texture image (Level 1+)	Choose a local image to use as the tuna's texture
Lighting/material controls (Level 2+)	Adjust light direction/position, enable lights, colors, intensities, material shininess, specular/diffuse colors, and texture blend
Level buttons	Level 0 is unlit; Level 1 adds Phong lighting; Level 2 enables lighting, material, and texture controls; Levels 3 to 5 are the music visualizer
Files
File	Who edits it	What it does
main.js	you	Startup, loading (shows the async sequence), render loop
shaders/basic.vert	you	Vertex shader: transforms vertices, passes data to the fragment shader
shaders/basic.frag	you	Fragment shader: texture sampling and Phong lighting
index.html	you (controls)	Page layout, level buttons, model dropdown, lighting and visualizer controls
visualizer.js	you	Levels 3 and up: the music visualizer (its own canvas, plain WebGL)
obj-loader.js	provided	OBJ parser: triangulation, de-indexing, normals, centering
helpers.js	provided	Shader, buffer and texture helpers; orbit camera
lib/gl-matrix-min.js	provided	gl-matrix 3.4.3 math library
models/	provided	Models and textures (see Credits)
walkthrough.html	provided	Annotated tour of the code: open http://localhost:8000/walkthrough.html
code-explorer.html	provided	The code without comments, explained in a side panel: http://localhost:8000/code-explorer.html

Places where your work goes are marked with TODO comments, labeled by topic: TODO (lighting), TODO (UI controls), TODO (artistic). Search for TODO to find them all.

Levels 3 to 5: music visualizer

Pick a level, then click Start (plays audio/song.mp3) or Choose audio file. The song pauses when you go back to Levels 0 to 2 and resumes when you return.

Level	What it shows
3	EQ bars: chrome bars showing the real spectrum (bass left, treble right), with scrolling history rows and peak caps
4	Crowd: 640 pill-shaped people scattered on the floor, each assigned a random frequency band (20 per band), jumping up to half their height when their band is loud
5	Tuna: 320 tuna (random bands, 10 per band) flopping onto their other side when their band is loud (intense hits add a full flip), seen up close

16 spotlights (overhead, left, right and front) move and change color with the music in every level: smooth sweeps on sustained notes, fast erratic moves and color snaps on rapid changes.

Input	Action
Space or Pause	Pause / play
Load another song	Pick any audio file

Audio file: put a song at audio/song.mp3, or use Choose audio file. Songs are not included in the repo.

Troubleshooting
A red error box appears: read it first; it usually names the file or shader line at fault. More detail is in the browser console (F12, or Cmd+Option+J / Ctrl+Shift+J).
"Could not fetch …": you probably opened the page as file://. Use a local server (above).
The model is magenta: the model has no texture coordinates, so the fallback color is used.
Credits
Spot (spot.obj, spot_texture.png): by Keenan Crane, released into the public domain. From Keenan's 3D Model Repository.
Tuna (tuna.obj, tuna_texture.png): modeled and painted for this project.
Utah teapot (teapot.obj) and brick texture (bricks.png): from the University of Utah CS 4600 Project 4 materials (Cem Yuksel). The teapot is Martin Newell's 1975 Utah teapot. No longer shown (replaced by the tuna).
gl-matrix: Brandon Jones and Colin MacKenzie IV, MIT license (see the header of lib/gl-matrix-min.js).