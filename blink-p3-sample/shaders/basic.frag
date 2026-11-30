#version 300 es
// basic.frag — STUDENT FILE. Decides the color of each pixel.
// Level 0 displays the texture; later levels add Phong lighting.
precision highp float;

in vec2 vTexCoord;
in vec3 vWorldNormal;   // interpolated normals are no longer unit length: normalize() before use
in vec3 vWorldPosition;

uniform sampler2D uTexture;
uniform bool uHasTexture;     // false if the model has no texture coordinates
uniform vec3 uFallbackColor;  // used when uHasTexture is false
uniform float uTime;          // seconds, wraps around every 1000 s (see main.js)
uniform bool uLightingEnabled;
uniform vec3 uCameraPosition;
uniform vec3 uAmbientColor;
uniform vec3 uDirectionalDirection;
uniform vec3 uDirectionalColor;
uniform bool uDirectionalEnabled;
uniform vec3 uSpotPosition;
uniform vec3 uSpotDirection;
uniform vec3 uSpotColor;
uniform bool uSpotEnabled;
uniform vec3 uSpotAttenuation;
uniform float uSpotInnerCutoff;
uniform float uSpotOuterCutoff;
uniform vec3 uMaterialDiffuse;
uniform vec3 uMaterialSpecular;
uniform float uMaterialShininess;
uniform bool uTextureEnabled;
uniform float uTextureStrength;

out vec4 fragColor;

vec3 normalizeOr(vec3 value, vec3 fallback) {
  float lengthSquared = dot(value, value);
  return lengthSquared > 0.000001 ? value * inversesqrt(lengthSquared) : fallback;
}

vec3 phongContribution(vec3 albedo, vec3 normal, vec3 viewDirection,
                       vec3 lightDirection, vec3 lightColor) {
  float diffuse = max(dot(normal, lightDirection), 0.0);
  float specular = 0.0;
  if (diffuse > 0.0) {
    vec3 reflectedDirection = reflect(-lightDirection, normal);
    specular = pow(max(dot(viewDirection, reflectedDirection), 0.0), uMaterialShininess);
  }
  return lightColor * (albedo * diffuse + uMaterialSpecular * specular);
}

void main() {
  vec3 baseColor = uHasTexture
    ? (uTextureEnabled ? mix(uMaterialDiffuse, texture(uTexture, vTexCoord).rgb, uTextureStrength) : uMaterialDiffuse)
    : uFallbackColor;

  if (!uLightingEnabled) {
    fragColor = vec4(baseColor, 1.0);
    return;
  }

  vec3 normal = normalize(vWorldNormal);
  vec3 viewDirection = normalize(uCameraPosition - vWorldPosition);
  vec3 lighting = uAmbientColor * baseColor;

  if (uDirectionalEnabled) {
    lighting += phongContribution(
      baseColor,
      normal,
      viewDirection,
      normalizeOr(uDirectionalDirection, vec3(0.0, 1.0, 0.0)),
      uDirectionalColor
    );
  }

  vec3 toSpot = uSpotPosition - vWorldPosition;
  float spotDistance = length(toSpot);
  vec3 spotLightDirection = toSpot / max(spotDistance, 0.0001);
  float spotAngle = dot(-spotLightDirection, normalizeOr(uSpotDirection, vec3(0.0, -1.0, 0.0)));
  float spotIntensity = smoothstep(uSpotOuterCutoff, uSpotInnerCutoff, spotAngle);
  float attenuation = 1.0 / (
    uSpotAttenuation.x +
    uSpotAttenuation.y * spotDistance +
    uSpotAttenuation.z * spotDistance * spotDistance
  );
  if (uSpotEnabled) {
    lighting += phongContribution(
      baseColor,
      normal,
      viewDirection,
      spotLightDirection,
      uSpotColor * spotIntensity * attenuation
    );
  }

  fragColor = vec4(lighting, 1.0);
}
