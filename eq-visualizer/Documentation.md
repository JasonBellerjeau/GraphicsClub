### Computer Graphics Project 3 Documentation
# By Ryan Sippy & Jason Bellerjeau

## Project Overview
You can find the project [Here](https://jasonbellerjeau.github.io/GraphicsClub/eq-visualizer/).

You can find our source code [Here](https://github.com/JasonBellerjeau/GraphicsClub).

The goal of this project was to create a light + color + texture "show".  To do this, we chose to create a music visualizer that would react to the music being played.  We also added a model viewer for the first two levels of the project.  The model viewer allows the user to view different models and textures with the different levels of lighting, material, and texture controls.  The music visualizer allows the user to see the music being played in a visual way, with different levels showing different visualizations of the music.

## Project Design Plan
Our original design for this project was to create a concert venue similar to the daft punk pyramid stage, as seen in the image below.  As we progressed through the project, we decided it would be more interesting to create a music visualizer that would react to the music being played.  We also decided to add a model viewer for the first two levels of the project, which would allow the user to view different models and textures.

![Daft Punk Pyramid Stage](./photos/Daft-Punk-Pyramid.jpg)

## Implementation
We implemented the project using WebGL2 and GLSL shaders.  The model viewer uses a textured triangle mesh loaded from an OBJ file, and the music visualizer uses the Web Audio API to analyze the audio being played.  The different levels of the project allow the user to explore different aspects of lighting, material, and texture controls, including Phong lighting, ambient lighting, point lights, directional lights, and texture mapping.  The music visualizer also provides different visualizations of the music being played.

Most of the lighting, material, and texture controls were implemented using GLSL shaders.  The shaders were written in GLSL and compiled at runtime.  The shaders were also used to implement the different visualizations of the music being played.  You can find the shaders here: [Shaders](./shaders/).

## Future Work
For the future, we would like to add more models and textures to the model viewer, as well as more visualizations to the music visualizer.  We would also like to add more controls for the user to customize the visualizations, such as changing the colors and shapes of the visualizations.  Additionally, we would like to add more interactivity to the project, such as allowing the user to control the camera and lighting in the model viewer, and allowing the user to control the visualizations in the music visualizer.

## Demo Video
[Demo Video](https://youtu.be/Qb-J7ccpxio)
