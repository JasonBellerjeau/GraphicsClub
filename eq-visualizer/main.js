// main.js — STUDENT FILE. Loads a model and its texture, then draws it every frame.
//
// Read this file top to bottom: main() runs the startup steps in order,
// loadModel() shows how we wait for files, and render() draws one frame.

import { parseOBJ } from './obj-loader.js';
import {
  loadText, loadImage, showError, getWebGL2Context, resizeCanvasToDisplaySize,
  createProgram, getUniforms, createAttributeBuffer, createIndexBuffer, createTexture,
  OrbitCamera,
} from './helpers.js';

const { mat3, mat4 } = glMatrix;

// -----------------------------------------------------------------------------
// Settings
// -----------------------------------------------------------------------------

// Each entry in the model dropdown (index.html) must have a matching key here.
const MODELS = {
  spot:   { obj: 'models/spot.obj',   texture: 'models/spot_texture.png' },
  teapot: { obj: 'models/teapot.obj', texture: 'models/bricks.png' },
  tuna:   { obj: 'models/tuna.obj',   texture: 'models/tuna_texture.png' }
};

// Must match the layout(location = N) numbers in shaders/basic.vert.
const ATTRIB = { position: 0, normal: 1, texCoord: 2 };

const BACKGROUND_COLOR = [0.15, 0.15, 0.17, 1.0];
const FALLBACK_COLOR = [1.0, 0.0, 1.0]; // magenta = "no texture coordinates"
const FIELD_OF_VIEW = (45 * Math.PI) / 180;
const DEFAULT_LIGHTING = {
  ambientColor: [1.0, 1.0, 1.0],
  ambientIntensity: 0.12,
  directional: {
    enabled: true,
    direction: [-0.45, 0.8, 0.55],
    color: [0.72, 0.78, 0.95],
    intensity: 1,
  },
  spot: {
    enabled: true,
    position: [2.5, 3.0, 2.5],
    direction: [-2.5, -3.0, -2.5],
    color: [1.0, 0.78, 0.58],
    intensity: 1,
  },
  spotAttenuation: [1.0, 0.09, 0.032],
  spotInnerCutoff: Math.cos((20 * Math.PI) / 180),
  spotOuterCutoff: Math.cos((30 * Math.PI) / 180),
  materialDiffuse: [1.0, 1.0, 1.0],
  materialSpecular: [0.5, 0.5, 0.5],
  materialSpecularStrength: 1,
  materialShininess: 32,
  textureEnabled: true,
  textureStrength: 1,
};
let level2Lighting = DEFAULT_LIGHTING;

// A float has about 7 significant digits. If time grew forever, animations in
// the shader would get choppy after a few hours, so we wrap it around instead.
const TIME_WRAP_SECONDS = 1000;

// -----------------------------------------------------------------------------
// State shared between the functions below
// -----------------------------------------------------------------------------
let gl;              // the WebGL2 context
let program;         // the compiled shader program
let uniforms;        // uniform locations, by name
let camera;          // OrbitCamera from helpers.js
let currentModel = null; // what render() draws: { name, vao, indexCount, texture, hasUVs, buffers }
let latestLoadId = 0;    // see loadModel()
const customModelImages = {};
let customTextureLoadId = 0;
const selectedLevelButton = document.querySelector('#project-levels button[aria-pressed="true"]');
let currentLevel = selectedLevelButton ? Number(selectedLevelButton.dataset.level) : 0;

document.addEventListener('projectlevelchange', (event) => {
  currentLevel = event.detail.level;
});

// -----------------------------------------------------------------------------
// Startup
// -----------------------------------------------------------------------------

// main() is async, so any error inside it becomes a rejected Promise.
// .catch(showError) puts that error on the page instead of failing silently.
main().catch(showError);

async function main() {
  const canvas = document.getElementById('canvas');
  gl = getWebGL2Context(canvas);
  gl.enable(gl.DEPTH_TEST);
  // Back-face culling stays OFF: the tuna's fins are single flat sheets, and
  // culling would make them disappear when seen from behind.

  // Step 1: load both shader files *at the same time*, then wait for both.
  // Promise.all resolves when every promise in the list has resolved.
  const [vertexSource, fragmentSource] = await Promise.all([
    loadText('shaders/basic.vert'),
    loadText('shaders/basic.frag'),
  ]);
  program = createProgram(gl, vertexSource, fragmentSource);
  uniforms = getUniforms(gl, program, [
    'uModel', 'uView', 'uProjection', 'uNormalMatrix',
    'uTexture', 'uHasTexture', 'uFallbackColor', 'uTime',
    'uLightingEnabled', 'uCameraPosition', 'uAmbientColor',
    'uDirectionalDirection', 'uDirectionalColor',
    'uDirectionalEnabled', 'uSpotPosition', 'uSpotDirection', 'uSpotColor',
    'uSpotEnabled', 'uSpotAttenuation',
    'uSpotInnerCutoff', 'uSpotOuterCutoff',
    'uMaterialDiffuse', 'uMaterialSpecular', 'uMaterialShininess',
    'uTextureEnabled', 'uTextureStrength',
  ]);

  camera = new OrbitCamera(canvas);

  // Step 2: load the first model. `await` pauses main() here until the OBJ
  // file AND its texture image have both arrived, so render() never runs
  // with a missing texture (the classic "black model" bug).
  const modelSelect = document.getElementById('model-select');
  await loadModel(modelSelect.value);

  // Step 3: hook up the page controls.
  const modelTextureControl = document.getElementById('model-texture-control');
  const textureInput = document.getElementById('model-texture');
  const level2Controls = document.getElementById('level2-controls');
  level2Lighting = readLevel2LightingControls();
  updateRangeOutputs(level2Controls);
  const updateTextureControlVisibility = () => {
    modelTextureControl.hidden = !['tuna', 'teapot'].includes(modelSelect.value) || currentLevel < 1;
    document.getElementById('model-texture-label').textContent = `${modelSelect.options[modelSelect.selectedIndex].text} texture image`;
    document.getElementById('model-texture-name').textContent = customModelImages[modelSelect.value]
      ? `Selected: ${customModelImages[modelSelect.value].name}`
      : `Using default texture (${MODELS[modelSelect.value].texture.split('/').pop()})`;
    level2Controls.hidden = currentLevel < 2;
  };
  updateTextureControlVisibility();
  document.addEventListener('projectlevelchange', updateTextureControlVisibility);
  level2Controls.addEventListener('input', () => {
    level2Lighting = readLevel2LightingControls();
    updateRangeOutputs(level2Controls);
  });

  modelSelect.addEventListener('change', () => {
    updateTextureControlVisibility();
    loadModel(modelSelect.value).catch(showError);
  });
  textureInput.addEventListener('change', () => {
    const file = textureInput.files[0];
    textureInput.value = '';
    if (!file) return;
    setModelTexture(modelSelect.value, file).catch(showError);
  });
  document.getElementById('reset-view').addEventListener('click', () => camera.reset());

  // Step 4: everything is ready, so start drawing.
  requestAnimationFrame(render);
}

// -----------------------------------------------------------------------------
// Loading a model
// -----------------------------------------------------------------------------

async function loadModel(name) {
  const files = MODELS[name];
  if (!files) throw new Error(`No model named "${name}" in MODELS (main.js).`);

  // If the user picks another model before this one finishes loading, the
  // newer request should win. Each call takes a ticket number; when the files
  // arrive we check that our ticket is still the latest.
  const loadId = ++latestLoadId;
  setStatus(`Loading ${name}…`);

  // Start both downloads at once and wait for both to finish.
  const [objText, image] = await Promise.all([
    loadText(files.obj),
    loadImage(files.texture),
  ]);
  if (loadId !== latestLoadId) return; // a newer loadModel() call took over

  const mesh = parseOBJ(objText);
  const textureImage = customModelImages[name]?.image || image;
  const newModel = uploadModel(mesh, textureImage, name);

  // Swap in the new model only now that it is complete. Until this line,
  // render() keeps drawing the previous one.
  if (currentModel) deleteModel(currentModel);
  currentModel = newModel;
  camera.reset();

  const triangles = mesh.indices.length / 3;
  const vertices = mesh.positions.length / 3;
  setStatus(`${name}: ${triangles.toLocaleString()} triangles, ${vertices.toLocaleString()} vertices`);
}

/** Copy mesh data and the texture image into GPU memory. */
function uploadModel(mesh, image, name) {
  // A vertex array object (VAO) records which buffers feed which attributes,
  // so drawing later only needs gl.bindVertexArray(vao).
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const buffers = [
    createAttributeBuffer(gl, ATTRIB.position, mesh.positions, 3),
    createAttributeBuffer(gl, ATTRIB.normal, mesh.normals, 3),
    createAttributeBuffer(gl, ATTRIB.texCoord, mesh.uvs, 2),
    createIndexBuffer(gl, mesh.indices),
  ];
  gl.bindVertexArray(null);

  return {
    name,
    vao,
    buffers,
    indexCount: mesh.indices.length,
    texture: createTexture(gl, image),
    hasUVs: mesh.hasUVs,
  };
}

async function setModelTexture(name, file) {
  const loadId = ++customTextureLoadId;
  const imageUrl = URL.createObjectURL(file);
  let image;
  try {
    image = await loadImage(imageUrl);
  } finally {
    URL.revokeObjectURL(imageUrl);
  }
  if (loadId !== customTextureLoadId) return;

  customModelImages[name] = { image, name: file.name };
  document.getElementById('model-texture-name').textContent = `Selected: ${file.name}`;
  if (currentModel && currentModel.name === name) {
    const texture = createTexture(gl, image);
    if (!texture) throw new Error('Could not create a WebGL texture from the selected image.');
    gl.deleteTexture(currentModel.texture);
    currentModel.texture = texture;
  }
  setStatus(`${name} texture updated: ${file.name}`);
}

/** Free the GPU memory of a model we no longer draw. */
function deleteModel(model) {
  gl.deleteVertexArray(model.vao);
  model.buffers.forEach((buffer) => gl.deleteBuffer(buffer));
  gl.deleteTexture(model.texture);
}

function setStatus(text) {
  document.getElementById('status').textContent = text;
}

function readLevel2LightingControls() {
  const value = (id) => Number(document.getElementById(id).value);
  const vector = (prefix) => ['x', 'y', 'z'].map((axis) => value(`${prefix}-${axis}`));
  const color = (id) => {
    const hex = document.getElementById(id).value;
    return [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16) / 255);
  };

  return {
    ambientColor: color('ambient-color'),
    ambientIntensity: value('ambient-intensity'),
    directional: {
      enabled: document.getElementById('directional-enabled').checked,
      direction: vector('directional'),
      color: color('directional-color'),
      intensity: value('directional-intensity'),
    },
    spot: {
      enabled: document.getElementById('spot-enabled').checked,
      position: vector('spot-position'),
      direction: vector('spot-direction'),
      color: color('spot-color'),
      intensity: value('spot-intensity'),
    },
    spotAttenuation: DEFAULT_LIGHTING.spotAttenuation,
    spotInnerCutoff: DEFAULT_LIGHTING.spotInnerCutoff,
    spotOuterCutoff: DEFAULT_LIGHTING.spotOuterCutoff,
    materialDiffuse: color('material-diffuse'),
    materialSpecular: color('material-specular'),
    materialSpecularStrength: value('material-specular-strength'),
    materialShininess: value('material-shininess'),
    textureEnabled: document.getElementById('texture-enabled').checked,
    textureStrength: value('texture-strength'),
  };
}

function updateRangeOutputs(container) {
  container.querySelectorAll('input[type="range"]').forEach((input) => {
    const output = document.getElementById(input.dataset.output);
    const precision = Number(input.step) < 1 ? 2 : 0;
    output.textContent = Number(input.value).toFixed(precision);
  });
}

function scaleColor(color, intensity) {
  return color.map((component) => component * intensity);
}

// -----------------------------------------------------------------------------
// Drawing
// -----------------------------------------------------------------------------

// The browser calls render() once per screen refresh (usually 60 times a
// second) and passes the time in milliseconds since the page loaded.
function render(timeMs) {
  // Levels 3 and up show the music visualizer (visualizer.js) instead of this viewer.
  if (currentLevel >= 3) {
    requestAnimationFrame(render);
    return;
  }
  resizeCanvasToDisplaySize(gl.canvas);
  gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
  gl.clearColor(...BACKGROUND_COLOR);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  // --- Matrices ---
  // The loader already centered the model and scaled it to fit in [-1, 1],
  // so the model matrix starts as the identity.
  const model = mat4.create();
  const view = camera.getViewMatrix();
  const aspect = gl.canvas.width / gl.canvas.height;
  const projection = mat4.perspective(mat4.create(), FIELD_OF_VIEW, aspect, 0.05, 100);
  // Normals need the inverse transpose of the model matrix so they stay
  // perpendicular to the surface under non-uniform scaling.
  const normalMatrix = mat3.normalFromMat4(mat3.create(), model);

  gl.useProgram(program);
  gl.uniformMatrix4fv(uniforms.uModel, false, model);
  gl.uniformMatrix4fv(uniforms.uView, false, view);
  gl.uniformMatrix4fv(uniforms.uProjection, false, projection);
  gl.uniformMatrix3fv(uniforms.uNormalMatrix, false, normalMatrix);
  gl.uniform1f(uniforms.uTime, (timeMs / 1000) % TIME_WRAP_SECONDS);

  // Level 1 introduces lighting; later levels retain these cumulative features.
  const lighting = currentLevel >= 2 ? level2Lighting : DEFAULT_LIGHTING;
  gl.uniform1i(uniforms.uLightingEnabled, currentLevel >= 1 ? 1 : 0);
  gl.uniform3fv(uniforms.uCameraPosition, camera.getPosition());
  gl.uniform3fv(uniforms.uAmbientColor, scaleColor(lighting.ambientColor, lighting.ambientIntensity));
  gl.uniform3fv(uniforms.uDirectionalDirection, lighting.directional.direction);
  gl.uniform3fv(uniforms.uDirectionalColor, scaleColor(lighting.directional.color, lighting.directional.intensity));
  gl.uniform1i(uniforms.uDirectionalEnabled, lighting.directional.enabled ? 1 : 0);
  gl.uniform3fv(uniforms.uSpotPosition, lighting.spot.position);
  gl.uniform3fv(uniforms.uSpotDirection, lighting.spot.direction);
  gl.uniform3fv(uniforms.uSpotColor, scaleColor(lighting.spot.color, lighting.spot.intensity));
  gl.uniform1i(uniforms.uSpotEnabled, lighting.spot.enabled ? 1 : 0);
  gl.uniform3fv(uniforms.uSpotAttenuation, lighting.spotAttenuation);
  gl.uniform1f(uniforms.uSpotInnerCutoff, lighting.spotInnerCutoff);
  gl.uniform1f(uniforms.uSpotOuterCutoff, lighting.spotOuterCutoff);
  gl.uniform3fv(uniforms.uMaterialDiffuse, lighting.materialDiffuse);
  gl.uniform3fv(uniforms.uMaterialSpecular, scaleColor(lighting.materialSpecular, lighting.materialSpecularStrength));
  gl.uniform1f(uniforms.uMaterialShininess, lighting.materialShininess);
  gl.uniform1i(uniforms.uTextureEnabled, lighting.textureEnabled ? 1 : 0);
  gl.uniform1f(uniforms.uTextureStrength, lighting.textureStrength);

  // --- Texture ---
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, currentModel.texture);
  gl.uniform1i(uniforms.uTexture, 0); // the sampler reads from texture unit 0
  gl.uniform1i(uniforms.uHasTexture, currentModel.hasUVs ? 1 : 0);
  gl.uniform3fv(uniforms.uFallbackColor, FALLBACK_COLOR);

  // TODO (artistic): update any values that change over time here.

  // --- Draw ---
  gl.bindVertexArray(currentModel.vao);
  gl.drawElements(gl.TRIANGLES, currentModel.indexCount, gl.UNSIGNED_INT, 0);
  gl.bindVertexArray(null);

  requestAnimationFrame(render);
}
