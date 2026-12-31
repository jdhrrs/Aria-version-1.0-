import {useEffect, useMemo, useRef, useState} from 'react';
import {COMPANION_PRESETS, FaceLandmarks, Mood, MOOD_STYLES} from '../types';
import type {SpeechShape} from '../hooks/useVoiceEngine';

interface PortraitFaceCanvasProps {
  portraitUrl: string;
  name: string;
  mood: Mood;
  audioLevel: number;
  speechShape?: SpeechShape;
  isListening: boolean;
  isSpeaking: boolean;
  isThinking: boolean;
  pointerOffset: {x: number; y: number};
  interactionPulse?: number;
}

const VERTEX_SHADER = `
attribute vec2 aPos;
varying vec2 vScreenUv;
void main() {
  vScreenUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `
precision highp float;

varying vec2 vScreenUv;

uniform sampler2D uTex;
uniform vec2 uCanvasSize;
uniform vec2 uImageSize;

uniform vec2 uLeftEye;
uniform vec2 uRightEye;
uniform vec2 uEyeRadius;
uniform float uEyeTilt;

uniform vec2 uMouth;
uniform vec2 uMouthRadius;

uniform vec2 uHeadCenter;
uniform float uHeadRadius;

uniform float uTime;
uniform float uBlink;
uniform float uMouthOpen;
uniform float uMouthSpread;
uniform float uMouthRound;
uniform float uSmile;
uniform vec2 uGaze;
uniform vec2 uHeadShift;
uniform float uHeadTilt;
uniform float uBreath;
uniform float uLean;

vec2 rot2d(vec2 p, float a) {
  float c = cos(a);
  float s = sin(a);
  return vec2(p.x * c - p.y * s, p.x * s + p.y * c);
}

vec2 toMetric(vec2 duv, float aspect) {
  return vec2(duv.x * aspect, duv.y);
}

vec2 fromMetric(vec2 dm, float aspect) {
  return vec2(dm.x / max(0.01, aspect), dm.y);
}

vec2 computeCoverUv(vec2 screenUv) {
  float canvasAspect = max(0.01, uCanvasSize.x / max(1.0, uCanvasSize.y));
  float imageAspect = max(0.01, uImageSize.x / max(1.0, uImageSize.y));

  vec2 uv = screenUv;
  // Focal point aligns with CSS object-[50%_22%]
  vec2 focal = vec2(0.5, 0.22);

  if (canvasAspect > imageAspect) {
    float scale = imageAspect / canvasAspect;
    uv.y = (uv.y - focal.y) * scale + focal.y;
  } else {
    float scale = canvasAspect / imageAspect;
    uv.x = (uv.x - focal.x) * scale + focal.x;
  }

  // Slight safety zoom (~3.5%) so head/background parallax never streaks at image borders
  uv = (uv - focal) / 1.035 + focal;
  return uv;
}

void applyEye(
  inout vec2 sampleUv,
  inout vec3 lidBlendColor,
  inout float lidBlendWeight,
  inout float softFoldMask,
  vec2 baseUv,
  vec2 eyeCenter,
  vec2 eyeRad,
  float tilt,
  float blink,
  vec2 gaze,
  float aspect
) {
  vec2 relMetric = rot2d(toMetric(baseUv - eyeCenter, aspect), -tilt);
  float radX = eyeRad.x * aspect;
  float radY = eyeRad.y;
  vec2 norm = vec2(relMetric.x / radX, relMetric.y / radY);

  float horizMask = 1.0 - smoothstep(0.86, 1.15, abs(norm.x));
  if (horizMask <= 0.001) {
    return;
  }

  float xClamped = clamp(abs(norm.x), 0.0, 1.0);
  float almondH = max(0.14, 1.0 - 0.72 * xClamped * xClamped);

  // Natural iris/pupil gaze shift inside the open eye aperture
  float localY = norm.y / almondH;
  float apertureDist = length(vec2(norm.x * 0.94, localY));
  float openAmt = 1.0 - blink;
  float irisZone = (1.0 - smoothstep(0.32, 0.88, apertureDist)) * openAmt * horizMask;
  vec2 gazeShiftMetric = rot2d(toMetric(gaze * irisZone, aspect), tilt);
  sampleUv -= fromMetric(gazeShiftMetric, aspect);

  if (blink <= 0.005) {
    return;
  }

  // Cover starts smoothly inside upper crease (-1.28) and descends to rest cleanly on lower lashes (+0.78)
  float topBound = -1.28 * almondH;
  float botBound = 1.08 * almondH;
  float meetY = 0.78 * almondH;
  float lidEdge = mix(-0.88 * almondH, meetY, blink);

  float upperMask =
    smoothstep(topBound - 0.25, topBound + 0.30, norm.y) *
    (1.0 - smoothstep(lidEdge - 0.14, lidEdge + 0.18, norm.y)) *
    horizMask *
    smoothstep(0.02, 0.20, blink);

  float lowerMask =
    smoothstep(lidEdge - 0.14, lidEdge + 0.18, norm.y) *
    (1.0 - smoothstep(botBound - 0.08, botBound + 0.32, norm.y)) *
    horizMask *
    smoothstep(0.35, 0.98, blink);

  if (upperMask > 0.002 || lowerMask > 0.002) {
    float vFrac = clamp((norm.y - topBound) / max(0.1, lidEdge - topBound), 0.0, 1.0);
    // Sample true 2D skin patch across both X & Y so there are zero vertical barcode streaks
    float patchY = mix(1.42, 2.08, vFrac) * radY;
    vec2 mA = rot2d(vec2((norm.x * 0.78 - 0.08) * radX, patchY), tilt);
    vec2 mB = rot2d(vec2((norm.x * 0.78 + 0.08) * radX, patchY), tilt);
    vec2 mTop = rot2d(vec2(norm.x * 0.75 * radX, -1.52 * radY), tilt);

    vec3 skin2d =
      (texture2D(uTex, clamp(eyeCenter + fromMetric(mA, aspect), 0.002, 0.998)).rgb +
        texture2D(uTex, clamp(eyeCenter + fromMetric(mB, aspect), 0.002, 0.998)).rgb) *
      0.5;
    vec3 topSkin = texture2D(uTex, clamp(eyeCenter + fromMetric(mTop, aspect), 0.002, 0.998)).rgb;

    if (upperMask > 0.002) {
      vec3 lidCol = mix(topSkin * 0.95, skin2d * 0.98, smoothstep(0.05, 0.65, vFrac));
      float dome = 0.90 + 0.12 * sin(vFrac * 3.14159265) - 0.06 * vFrac * vFrac;
      lidCol *= dome;
      lidBlendColor = mix(lidBlendColor, lidCol, upperMask);
      lidBlendWeight = max(lidBlendWeight, upperMask);
    }

    if (lowerMask > 0.002) {
      vec2 mBot = rot2d(vec2(norm.x * 0.78 * radX, 1.55 * radY), tilt);
      vec3 botSkin =
        texture2D(uTex, clamp(eyeCenter + fromMetric(mBot, aspect), 0.002, 0.998)).rgb * 0.97;
      lidBlendColor = mix(lidBlendColor, botSkin, lowerMask);
      lidBlendWeight = max(lidBlendWeight, lowerMask);
    }

    // Soft natural eyelid crease shadow along the descending lash fold
    float lashDist = abs(norm.y - lidEdge);
    float fold = (1.0 - smoothstep(0.0, 0.34, lashDist)) * horizMask * smoothstep(0.15, 0.85, blink);
    softFoldMask = max(softFoldMask, fold);
  }
}

void main() {
  float aspect = uImageSize.x / max(1.0, uImageSize.y);
  vec2 baseUv = computeCoverUv(vScreenUv);

  // Attentive lean-in zoom around head center
  baseUv = (baseUv - uHeadCenter) / (1.0 + uLean) + uHeadCenter;

  // Smooth isotropic 2.5D head-and-neck falloff so background stays anchored
  vec2 toHeadMetric = toMetric(baseUv - uHeadCenter, aspect);
  float headDist = length(vec2(toHeadMetric.x, toHeadMetric.y * 0.84)) / max(0.05, uHeadRadius);
  float headWeight = 1.0 - smoothstep(0.38, 1.62, headDist);

  // Natural upper-torso, shoulder & subtle chin breathing cycle
  float chestWeight = smoothstep(0.38, 0.72, baseUv.y) * (1.0 - smoothstep(0.86, 1.02, baseUv.y));
  vec2 breathShift = vec2(0.0, uBreath * (chestWeight + headWeight * 0.42));

  // Subtle background counter-parallax for depth
  vec2 bgShift = -uHeadShift * 0.20 * (1.0 - headWeight);

  // Isotropic head tilt & translation
  vec2 rotatedHeadOffset = rot2d(toHeadMetric, uHeadTilt * headWeight) - toHeadMetric;
  vec2 warpedUv =
    baseUv -
    (uHeadShift * headWeight) -
    fromMetric(rotatedHeadOffset, aspect) +
    breathShift +
    bgShift;

  // Subtle smile corner lift + horizontal vowel shaping aligned with mouth tilt
  vec2 mouthRelMetric = rot2d(toMetric(warpedUv - uMouth, aspect), -uEyeTilt);
  float mouthRadX = uMouthRadius.x * aspect;
  float mouthRadY = uMouthRadius.y;
  vec2 mouthNorm = vec2(mouthRelMetric.x / mouthRadX, mouthRelMetric.y / mouthRadY);

  float cornerDist = length(vec2(abs(mouthNorm.x) - 0.90, mouthNorm.y * 0.65));
  float smileMask = 1.0 - smoothstep(0.15, 0.92, cornerDist);
  vec2 smileMetric = rot2d(vec2(0.0, uSmile * 0.0022 * smileMask), uEyeTilt);
  warpedUv += fromMetric(smileMetric, aspect);

  // Subtle horizontal corner spread ("ee"/"ih") vs lip rounding ("oh"/"ou")
  float cornerShapeMask =
    smoothstep(0.12, 0.85, abs(mouthNorm.x)) *
    (1.0 - smoothstep(0.85, 1.45, abs(mouthNorm.x))) *
    (1.0 - smoothstep(0.8, 2.2, abs(mouthNorm.y)));
  float horizShape = (uMouthRound * 0.14 - uMouthSpread * 0.09) * sign(mouthNorm.x) * cornerShapeMask;
  warpedUv += fromMetric(rot2d(vec2(horizShape * mouthRadX, 0.0), uEyeTilt), aspect);

  // Curved natural lip seam + anatomical solid-jaw translation
  float seamCurve = -0.34 * clamp(mouthNorm.x * mouthNorm.x, 0.0, 1.0);
  float yRel = mouthNorm.y - seamCurve;
  float archBase = max(0.0, 1.0 - mouthNorm.x * mouthNorm.x);
  float arch = pow(archBase, 1.38);
  float jawWidthMask = 1.0 - smoothstep(0.68, 1.32, abs(mouthNorm.x));

  float openNorm = uMouthOpen * (0.72 - uMouthSpread * 0.14) * arch;
  float upperOpenY = -0.11 * openNorm;
  float lowerOpenY = 0.89 * openNorm;
  float mouthGapMask = 0.0;
  float mouthGapT = 0.0;
  float mouthHorizArch = arch;

  if (uMouthOpen > 0.012 && jawWidthMask > 0.001) {
    float activeMask = smoothstep(0.012, 0.06, uMouthOpen) * jawWidthMask;

    if (yRel < upperOpenY && yRel > -0.92) {
      // Gentle upper-lip edge lift tapered smoothly into philtrum so nose stays 100% anchored
      float philtrumTaper = 1.0 - smoothstep(-0.08, -0.92, yRel);
      float deltaY = -upperOpenY * philtrumTaper * activeMask * 0.72;
      warpedUv += fromMetric(rot2d(vec2(0.0, deltaY * mouthRadY), uEyeTilt), aspect);
    } else if (yRel > lowerOpenY && yRel < 4.3) {
      // Solid anatomical lower-lip & chin drop (preserves exact lower-lip thickness & contour)
      float chinTaper = 1.0 - smoothstep(1.35, 4.3, yRel);
      float deltaY = -lowerOpenY * chinTaper * activeMask;
      warpedUv += fromMetric(rot2d(vec2(0.0, deltaY * mouthRadY), uEyeTilt), aspect);
    } else if (yRel >= upperOpenY && yRel <= lowerOpenY && arch > 0.025) {
      // Crisp lip rims enclosing natural recessed oral cavity
      mouthGapT = clamp((yRel - upperOpenY) / max(0.03, lowerOpenY - upperOpenY), 0.0, 1.0);
      float cornerFade = smoothstep(0.025, 0.30, arch);
      float lipEdgeFeather = smoothstep(0.0, 0.16, mouthGapT) * smoothstep(1.0, 0.84, mouthGapT);
      mouthGapMask = cornerFade * lipEdgeFeather * smoothstep(0.03, 0.14, uMouthOpen);

      float seamSrcY = mix(-0.02, 0.02, mouthGapT);
      warpedUv += fromMetric(rot2d(vec2(0.0, (seamSrcY - yRel) * mouthRadY), uEyeTilt), aspect);
    }
  }

  // Eyelid blink + iris gaze
  vec3 lidColor = vec3(0.0);
  float lidWeight = 0.0;
  float softFold = 0.0;
  vec2 eyeUv = warpedUv;
  applyEye(
    eyeUv,
    lidColor,
    lidWeight,
    softFold,
    warpedUv,
    uLeftEye,
    uEyeRadius,
    uEyeTilt,
    uBlink,
    uGaze,
    aspect
  );
  applyEye(
    eyeUv,
    lidColor,
    lidWeight,
    softFold,
    warpedUv,
    uRightEye,
    uEyeRadius,
    uEyeTilt,
    uBlink,
    uGaze,
    aspect
  );

  vec2 clampedUv = clamp(eyeUv, vec2(0.002), vec2(0.998));
  vec4 color = texture2D(uTex, clampedUv);

  // Smooth 2D eyelid skin blend & soft natural lash fold shadow during blink
  color.rgb = mix(color.rgb, lidColor, clamp(lidWeight, 0.0, 1.0));
  color.rgb = mix(color.rgb, color.rgb * vec3(0.64, 0.54, 0.50), softFold * 0.40);

  // Recessed oral cavity depth with subtle upper-tooth ambient highlight when widely parted
  if (mouthGapMask > 0.001) {
    vec3 cavityColor = vec3(0.082, 0.038, 0.042);
    float teethZone =
      smoothstep(0.12, 0.26, mouthGapT) *
      (1.0 - smoothstep(0.28, 0.50, mouthGapT)) *
      smoothstep(0.28, 0.72, uMouthOpen) *
      smoothstep(0.25, 0.75, mouthHorizArch);
    vec3 softTeethTint = vec3(0.42, 0.36, 0.33);
    vec3 interior = mix(cavityColor, softTeethTint, teethZone * 0.44);
    color.rgb = mix(color.rgb, interior, mouthGapMask * 0.92);
  }

  gl_FragColor = color;
}
`;

function getLandmarksForUrl(url: string): FaceLandmarks {
  const found = COMPANION_PRESETS.find((p) => p.portraitUrl === url);
  return found?.landmarks ?? COMPANION_PRESETS[0].landmarks;
}

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.warn('[PortraitFaceCanvas] shader compile error:', gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export function PortraitFaceCanvas({
  portraitUrl,
  name,
  mood,
  audioLevel,
  speechShape,
  isListening,
  isSpeaking,
  isThinking,
  pointerOffset,
  interactionPulse = 0,
}: PortraitFaceCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [use2dFallback, setUse2dFallback] = useState(false);
  const [imgReady, setImgReady] = useState(false);

  const propsRef = useRef({
    mood,
    audioLevel,
    speechShape,
    isListening,
    isSpeaking,
    isThinking,
    pointerOffset,
    interactionPulse,
  });

  useEffect(() => {
    propsRef.current = {
      mood,
      audioLevel,
      speechShape,
      isListening,
      isSpeaking,
      isThinking,
      pointerOffset,
      interactionPulse,
    };
  }, [
    mood,
    audioLevel,
    speechShape,
    isListening,
    isSpeaking,
    isThinking,
    pointerOffset,
    interactionPulse,
  ]);

  const landmarks = useMemo(() => getLandmarksForUrl(portraitUrl), [portraitUrl]);
  const landmarksRef = useRef(landmarks);
  useEffect(() => {
    landmarksRef.current = landmarks;
  }, [landmarks]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const motionScale = prefersReduced ? 0.55 : 1.0;

    let gl: WebGLRenderingContext | null = null;
    try {
      gl = canvas.getContext('webgl', {
        alpha: false,
        antialias: true,
        powerPreference: 'high-performance',
      });
    } catch {
      gl = null;
    }

    if (!gl) {
      setUse2dFallback(true);
      return;
    }

    const vert = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const frag = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    if (!vert || !frag) {
      setUse2dFallback(true);
      return;
    }

    const program = gl.createProgram();
    if (!program) {
      setUse2dFallback(true);
      return;
    }
    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.warn('[PortraitFaceCanvas] program link error:', gl.getProgramInfoLog(program));
      setUse2dFallback(true);
      return;
    }

    setUse2dFallback(false);
    gl.useProgram(program);

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const aPos = gl.getAttribLocation(program, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const uLoc = {
      tex: gl.getUniformLocation(program, 'uTex'),
      canvasSize: gl.getUniformLocation(program, 'uCanvasSize'),
      imageSize: gl.getUniformLocation(program, 'uImageSize'),
      leftEye: gl.getUniformLocation(program, 'uLeftEye'),
      rightEye: gl.getUniformLocation(program, 'uRightEye'),
      eyeRadius: gl.getUniformLocation(program, 'uEyeRadius'),
      eyeTilt: gl.getUniformLocation(program, 'uEyeTilt'),
      mouth: gl.getUniformLocation(program, 'uMouth'),
      mouthRadius: gl.getUniformLocation(program, 'uMouthRadius'),
      headCenter: gl.getUniformLocation(program, 'uHeadCenter'),
      headRadius: gl.getUniformLocation(program, 'uHeadRadius'),
      time: gl.getUniformLocation(program, 'uTime'),
      blink: gl.getUniformLocation(program, 'uBlink'),
      mouthOpen: gl.getUniformLocation(program, 'uMouthOpen'),
      mouthSpread: gl.getUniformLocation(program, 'uMouthSpread'),
      mouthRound: gl.getUniformLocation(program, 'uMouthRound'),
      smile: gl.getUniformLocation(program, 'uSmile'),
      gaze: gl.getUniformLocation(program, 'uGaze'),
      headShift: gl.getUniformLocation(program, 'uHeadShift'),
      headTilt: gl.getUniformLocation(program, 'uHeadTilt'),
      breath: gl.getUniformLocation(program, 'uBreath'),
      lean: gl.getUniformLocation(program, 'uLean'),
    };

    let disposed = false;
    let imageLoaded = false;
    let imageSize = {w: 896, h: 1200};

    // Fast, crisp human blink state machine (~70ms close, ~20ms touch, ~110ms open)
    let blinkPhase: 'idle' | 'closing' | 'hold' | 'opening' = 'idle';
    let blinkProgress = 0;
    let blinkTimer = 0.7;
    let doubleBlinkQueued = false;

    // Smoothed kinetic state
    let lastTs = performance.now();
    let elapsed = 0;
    let curMouth = 0;
    let curMouthSpread = 0;
    let curMouthRound = 0;
    let curSmile = 0;
    let curGazeX = 0;
    let curGazeY = 0;
    let curHeadX = 0;
    let curHeadY = 0;
    let curTilt = 0;
    let curLean = 0;
    let prevThinking = false;
    let prevListening = false;
    let lastPulse = propsRef.current.interactionPulse;
    let nodEnvelope = 0;
    let saccadeTarget = {x: 0, y: 0};
    let nextSaccade = 1.2;

    const resize = () => {
      const parent = canvas.parentElement;
      const cw = canvas.clientWidth || parent?.clientWidth || 1;
      const ch = canvas.clientHeight || parent?.clientHeight || 1;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor(cw * dpr));
      const h = Math.max(1, Math.floor(ch * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.viewport(0, 0, canvas.width, canvas.height);
    };
    resize();
    const resizeObs = new ResizeObserver(resize);
    resizeObs.observe(canvas);

    const drawFrame = () => {
      if (!imageLoaded || !gl) return;
      if (canvas.width <= 1 || canvas.height <= 1) {
        resize();
      }
      const lm = landmarksRef.current;
      const breath =
        (Math.sin(elapsed * 1.32) * 0.0062 + Math.sin(elapsed * 2.64) * 0.0012) * motionScale;

      gl.uniform1i(uLoc.tex, 0);
      gl.uniform2f(uLoc.canvasSize, canvas.width, canvas.height);
      gl.uniform2f(uLoc.imageSize, imageSize.w, imageSize.h);

      gl.uniform2f(uLoc.leftEye, lm.leftEye[0], lm.leftEye[1]);
      gl.uniform2f(uLoc.rightEye, lm.rightEye[0], lm.rightEye[1]);
      gl.uniform2f(uLoc.eyeRadius, lm.eyeRadius[0], lm.eyeRadius[1]);
      gl.uniform1f(uLoc.eyeTilt, lm.eyeTilt);

      gl.uniform2f(uLoc.mouth, lm.mouth[0], lm.mouth[1]);
      gl.uniform2f(uLoc.mouthRadius, lm.mouthRadius[0], lm.mouthRadius[1]);

      gl.uniform2f(uLoc.headCenter, lm.headCenter[0], lm.headCenter[1]);
      gl.uniform1f(uLoc.headRadius, lm.headRadius);

      gl.uniform1f(uLoc.time, elapsed);
      gl.uniform1f(uLoc.blink, blinkProgress);
      gl.uniform1f(uLoc.mouthOpen, curMouth);
      gl.uniform1f(uLoc.mouthSpread, curMouthSpread);
      gl.uniform1f(uLoc.mouthRound, curMouthRound);
      gl.uniform1f(uLoc.smile, curSmile);
      gl.uniform2f(uLoc.gaze, curGazeX, curGazeY);
      gl.uniform2f(uLoc.headShift, curHeadX, curHeadY);
      gl.uniform1f(uLoc.headTilt, curTilt);
      gl.uniform1f(uLoc.breath, breath);
      gl.uniform1f(uLoc.lean, curLean);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    setImgReady(false);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => {
      if (disposed || !gl) return;
      imageSize = {w: img.naturalWidth || 896, h: img.naturalHeight || 1200};
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      imageLoaded = true;
      resize();
      drawFrame();
      setImgReady(true);
    };
    img.onerror = () => {
      if (!disposed) setUse2dFallback(true);
    };
    img.src = portraitUrl;

    let rafId = 0;
    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick);
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;
      elapsed += dt;

      if (!imageLoaded) return;

      const {
        mood: activeMood,
        audioLevel: level,
        speechShape: shape,
        isListening: listening,
        isSpeaking: speaking,
        isThinking: thinking,
        pointerOffset: ptr,
        interactionPulse: pulse,
      } = propsRef.current;

      if (pulse !== lastPulse) {
        lastPulse = pulse;
        nodEnvelope = 1.0;
        if (blinkPhase === 'idle') blinkTimer = Math.min(blinkTimer, 0.04);
      }
      if ((thinking && !prevThinking) || (listening && !prevListening)) {
        nodEnvelope = Math.max(nodEnvelope, 0.7);
        if (blinkPhase === 'idle') blinkTimer = Math.min(blinkTimer, 0.08);
      }
      prevThinking = thinking;
      prevListening = listening;

      if (nodEnvelope > 0) {
        nodEnvelope = Math.max(0, nodEnvelope - dt * 2.2);
      }

      // Natural snappy human blink cadence (~60ms close, 15ms hold, ~95ms open)
      if (blinkPhase === 'idle') {
        blinkTimer -= dt;
        if (blinkTimer <= 0) {
          blinkPhase = 'closing';
          doubleBlinkQueued = Math.random() < 0.14;
        }
      } else if (blinkPhase === 'closing') {
        blinkProgress = Math.min(1, blinkProgress + dt * 16.5);
        if (blinkProgress >= 1) {
          blinkPhase = 'hold';
          blinkTimer = 0.015;
        }
      } else if (blinkPhase === 'hold') {
        blinkTimer -= dt;
        if (blinkTimer <= 0) {
          blinkPhase = 'opening';
        }
      } else if (blinkPhase === 'opening') {
        blinkProgress = Math.max(0, blinkProgress - dt * 10.5);
        if (blinkProgress <= 0) {
          blinkPhase = 'idle';
          if (doubleBlinkQueued) {
            doubleBlinkQueued = false;
            blinkTimer = 0.14;
          } else {
            blinkTimer = thinking ? 2.4 + Math.random() * 2.5 : 3.0 + Math.random() * 3.6;
          }
        }
      }

      // Micro eye saccades & thoughtful glancing
      nextSaccade -= dt;
      if (nextSaccade <= 0) {
        if (thinking) {
          saccadeTarget = {
            x: (Math.random() > 0.5 ? 1 : -1) * (0.0024 + Math.random() * 0.0014),
            y: -0.0016 - Math.random() * 0.0010,
          };
          nextSaccade = 1.0 + Math.random() * 1.2;
        } else {
          saccadeTarget = {
            x: (Math.random() - 0.5) * 0.0026,
            y: (Math.random() - 0.5) * 0.0016,
          };
          nextSaccade = 1.5 + Math.random() * 2.4;
        }
      }

      const targetGazeX = Math.max(
        -0.0045,
        Math.min(0.0045, (ptr.x * 0.0038 + saccadeTarget.x) * motionScale)
      );
      const targetGazeY = Math.max(
        -0.0030,
        Math.min(0.0030, (ptr.y * 0.0026 + saccadeTarget.y) * motionScale)
      );
      curGazeX += (targetGazeX - curGazeX) * Math.min(1, dt * 8.5);
      curGazeY += (targetGazeY - curGazeY) * Math.min(1, dt * 8.5);

      // Natural head micro-motion, speaking emphasis nods, and thinking/listening tilts
      const idleSwayX =
        (Math.sin(elapsed * 0.65) * 0.0105 + Math.sin(elapsed * 1.37) * 0.0038) * motionScale;
      const idleSwayY =
        (Math.sin(elapsed * 0.88) * 0.0068 + Math.cos(elapsed * 1.72) * 0.0024) * motionScale;
      const speakNodY = speaking
        ? Math.sin(elapsed * 5.2) * (0.0026 + level * 0.0052) * motionScale
        : 0;
      const speakSwayX = speaking ? Math.sin(elapsed * 2.3) * 0.0048 * motionScale : 0;
      const tapNodY = Math.sin(nodEnvelope * Math.PI) * 0.010 * motionScale;

      const targetHeadX = ptr.x * 0.013 * motionScale + idleSwayX + speakSwayX;
      const targetHeadY = ptr.y * 0.009 * motionScale + idleSwayY + speakNodY + tapNodY;
      curHeadX += (targetHeadX - curHeadX) * Math.min(1, dt * 4.8);
      curHeadY += (targetHeadY - curHeadY) * Math.min(1, dt * 4.8);

      const moodTilt =
        thinking
          ? 0.032
          : listening
            ? -0.022
            : activeMood === 'playful'
              ? 0.024
              : 0;
      const targetTilt =
        (Math.sin(elapsed * 0.56) * 0.028 +
          Math.sin(elapsed * 1.18) * 0.008 +
          ptr.x * -0.025 +
          moodTilt) *
        motionScale;
      curTilt += (targetTilt - curTilt) * Math.min(1, dt * 4.2);

      const targetLean = (listening ? 0.026 : speaking ? 0.014 : 0.0) * motionScale;
      curLean += (targetLean - curLean) * Math.min(1, dt * 3.5);

      // Direct acoustic + formant speech articulation without out-of-sync fake wobbling
      const rawJaw = shape ? shape.jaw : level;
      const targetMouth =
        speaking && rawJaw > 0.025 ? Math.min(0.92, Math.pow(rawJaw, 0.88) * 0.96) : 0;
      const targetSpread = speaking && shape ? shape.spread : 0;
      const targetRound = speaking && shape ? shape.round : 0;
      curMouth += (targetMouth - curMouth) * Math.min(1, dt * (targetMouth > curMouth ? 28 : 19));
      curMouthSpread += (targetSpread - curMouthSpread) * Math.min(1, dt * 16);
      curMouthRound += (targetRound - curMouthRound) * Math.min(1, dt * 16);

      const targetSmile =
        activeMood === 'happy' || activeMood === 'playful'
          ? 1
          : activeMood === 'sad'
            ? -0.45
            : 0.15;
      curSmile += (targetSmile - curSmile) * Math.min(1, dt * 3.5);

      drawFrame();
    };

    rafId = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      resizeObs.disconnect();
      gl?.deleteTexture(texture);
      gl?.deleteBuffer(buffer);
      gl?.deleteProgram(program);
      gl?.deleteShader(vert);
      gl?.deleteShader(frag);
    };
  }, [portraitUrl]);

  // Animated Canvas 2D fallback if WebGL is unavailable
  useEffect(() => {
    if (!use2dFallback) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let disposed = false;
    let imageLoaded = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => {
      if (disposed) return;
      imageLoaded = true;
      setImgReady(true);
    };
    img.src = portraitUrl;

    let rafId = 0;
    let lastTs = performance.now();
    let elapsed = 0;
    let blinkTimer = 0.7;
    let blinkProgress = 0;
    let blinkDir: -1 | 0 | 1 = 0;

    const draw2d = (now: number) => {
      rafId = requestAnimationFrame(draw2d);
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;
      elapsed += dt;
      if (!imageLoaded) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cw = Math.max(1, canvas.clientWidth);
      const ch = Math.max(1, canvas.clientHeight);
      const pw = Math.floor(cw * dpr);
      const ph = Math.floor(ch * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }

      if (blinkDir === 0) {
        blinkTimer -= dt;
        if (blinkTimer <= 0) blinkDir = 1;
      } else if (blinkDir === 1) {
        blinkProgress = Math.min(1, blinkProgress + dt * 15);
        if (blinkProgress >= 1) blinkDir = -1;
      } else {
        blinkProgress = Math.max(0, blinkProgress - dt * 9.5);
        if (blinkProgress <= 0) {
          blinkDir = 0;
          blinkTimer = 2.6 + Math.random() * 3.0;
        }
      }

      const {isSpeaking: speaking, audioLevel: level, pointerOffset: ptr} = propsRef.current;
      const lm = landmarksRef.current;

      const scaleCover = Math.max(pw / img.naturalWidth, ph / img.naturalHeight) * 1.04;
      const drawW = img.naturalWidth * scaleCover;
      const drawH = img.naturalHeight * scaleCover;
      const baseX = (pw - drawW) * 0.5;
      const baseY = (ph - drawH) * 0.22;

      const swayX = Math.sin(elapsed * 0.68) * (pw * 0.008) + ptr.x * (pw * 0.01);
      const swayY = Math.sin(elapsed * 1.25) * (ph * 0.006) + ptr.y * (ph * 0.008);
      const tilt = Math.sin(elapsed * 0.55) * 0.018;

      ctx.clearRect(0, 0, pw, ph);
      ctx.save();
      ctx.translate(pw * 0.5 + swayX, ph * 0.35 + swayY);
      ctx.rotate(tilt);
      ctx.translate(-pw * 0.5, -ph * 0.35);
      ctx.drawImage(img, baseX, baseY, drawW, drawH);

      // Soft blink eyelids cropped from real upper-lid skin above each eye
      if (blinkProgress > 0.04) {
        [lm.leftEye, lm.rightEye].forEach(([ex, ey]) => {
          const cx = baseX + ex * drawW;
          const cy = baseY + ey * drawH;
          const rx = lm.eyeRadius[0] * drawW * 0.92;
          const ry = lm.eyeRadius[1] * drawH * 0.95 * blinkProgress;
          const sx = (ex - lm.eyeRadius[0] * 0.6) * img.naturalWidth;
          const sy = (ey - lm.eyeRadius[1] * 1.75) * img.naturalHeight;
          const sw = lm.eyeRadius[0] * 1.2 * img.naturalWidth;
          const sh = lm.eyeRadius[1] * 0.65 * img.naturalHeight;

          ctx.save();
          ctx.translate(cx, cy - ry * 0.25);
          ctx.rotate(lm.eyeTilt);
          ctx.beginPath();
          ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
          ctx.clip();
          ctx.drawImage(img, sx, sy, sw, sh, -rx, -ry, rx * 2, ry * 2);
          ctx.restore();
        });
      }

      if (speaking && level > 0.04) {
        const mouthAmt = Math.min(0.9, Math.pow(level, 0.8));
        const mx = baseX + lm.mouth[0] * drawW;
        const my = baseY + (lm.mouth[1] + 0.002 * mouthAmt) * drawH;
        const rx = lm.mouthRadius[0] * drawW * 0.55;
        const ry = lm.mouthRadius[1] * drawH * 0.42 * mouthAmt;
        ctx.fillStyle = 'rgba(42, 18, 18, 0.72)';
        ctx.beginPath();
        ctx.ellipse(mx, my, rx, ry, lm.eyeTilt, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    };

    rafId = requestAnimationFrame(draw2d);
    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
    };
  }, [portraitUrl, use2dFallback]);

  const filter = (MOOD_STYLES[mood] ?? MOOD_STYLES.neutral).filter;

  return (
    <div className="relative h-full w-full overflow-hidden">
      {!imgReady && (
        <img
          src={portraitUrl}
          alt={`Studio portrait of ${name}`}
          referrerPolicy="no-referrer"
          className="pointer-events-none absolute inset-0 z-10 h-full w-full object-cover object-[50%_22%]"
          style={{filter}}
        />
      )}
      <canvas
        ref={canvasRef}
        aria-label={`Live animated portrait of ${name}`}
        className="block h-full w-full transition-[filter] duration-700"
        style={{filter}}
      />
    </div>
  );
}
