import {useEffect, useRef, useState} from 'react';
import * as THREE from 'three';
import {RoomEnvironment} from 'three/examples/jsm/environments/RoomEnvironment.js';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {VRM, VRMLoaderPlugin, VRMUtils} from '@pixiv/three-vrm';
import {RotateCw, Upload} from 'lucide-react';
import {Mood, MOOD_STYLES} from '../types';
import type {SpeechShape} from '../hooks/useVoiceEngine';

interface VrmAvatarCanvasProps {
  vrmObjectUrl: string | null;
  vrmFileName: string | null;
  mood: Mood;
  audioLevel: number;
  speechShape?: SpeechShape;
  isSpeaking?: boolean;
  onSelectVrmFile: (file: File) => void;
}

const _headWorldPos = new THREE.Vector3();
const _leftUpperPos = new THREE.Vector3();
const _leftLowerPos = new THREE.Vector3();
const _box = new THREE.Box3();
const _boxSize = new THREE.Vector3();

export function VrmAvatarCanvas({
  vrmObjectUrl,
  vrmFileName,
  mood,
  audioLevel,
  speechShape,
  isSpeaking = false,
  onSelectVrmFile,
}: VrmAvatarCanvasProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const vrmRef = useRef<VRM | null>(null);
  const moodRef = useRef<Mood>(mood);
  const audioRef = useRef<number>(audioLevel);
  const speechShapeRef = useRef<SpeechShape | undefined>(speechShape);
  const isSpeakingRef = useRef<boolean>(isSpeaking);
  const pointerRef = useRef<{x: number; y: number}>({x: 0, y: 0});
  const baseYawRef = useRef<number>(0);
  const userFlipRef = useRef<boolean>(false);
  const [flipped180, setFlipped180] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    moodRef.current = mood;
  }, [mood]);

  useEffect(() => {
    audioRef.current = audioLevel;
  }, [audioLevel]);

  useEffect(() => {
    speechShapeRef.current = speechShape;
  }, [speechShape]);

  useEffect(() => {
    isSpeakingRef.current = isSpeaking;
  }, [isSpeaking]);

  useEffect(() => {
    userFlipRef.current = flipped180;
    if (vrmRef.current) {
      vrmRef.current.scene.rotation.y = baseYawRef.current + (flipped180 ? Math.PI : 0);
    }
  }, [flipped180]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container || !vrmObjectUrl) return;

    setLoading(true);
    setError(null);
    setFlipped180(false);
    userFlipRef.current = false;

    const width = container.clientWidth || 480;
    const height = container.clientHeight || 640;

    const isSoftwareGl = (() => {
      try {
        const probe = document.createElement('canvas').getContext('webgl2');
        if (!probe) return true;
        const ext = probe.getExtension('WEBGL_debug_renderer_info');
        const param = ext ? ext.UNMASKED_RENDERER_WEBGL : probe.RENDERER;
        const gpu = String(probe.getParameter(param));
        probe.getExtension('WEBGL_lose_context')?.loseContext();
        return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
      } catch {
        return false;
      }
    })();

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      alpha: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const envTex = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmremGenerator.dispose();

    const camera = new THREE.PerspectiveCamera(26, width / height, 0.1, 20);
    camera.position.set(0, 1.38, 1.42);
    let baseHeadY = 1.4;

    const hemi = new THREE.HemisphereLight(0xfff4e6, 0x1e2432, 1.35);
    scene.add(hemi);
    const keyLight = new THREE.DirectionalLight(0xffe9ce, 1.75);
    keyLight.position.set(1.2, 1.9, 1.6);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0x9ab4e8, 0.9);
    rimLight.position.set(-1.3, 1.5, -1.4);
    scene.add(rimLight);

    const lookTarget = new THREE.Object3D();
    lookTarget.position.set(0, baseHeadY, 1.45);
    scene.add(lookTarget);

    let disposed = false;
    let frameId = 0;
    const visemeWeights = {aa: 0, ih: 0, ou: 0, ee: 0, oh: 0};
    let blinkTargets: string[] = ['blink'];
    let blinkPhase: 'idle' | 'closing' | 'hold' | 'opening' = 'idle';
    let blinkVal = 0;
    let blinkTimer = 1.1;
    const clock = new THREE.Clock();

    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));
    loader.load(
      vrmObjectUrl,
      (gltf) => {
        if (disposed) return;
        const loadedVrm = gltf.userData.vrm as VRM | undefined;
        if (!loadedVrm) {
          setError('That file did not contain a valid VRM avatar.');
          setLoading(false);
          return;
        }

        // VRM 0.x faces -Z (needs 180° Y rotation); VRM 1.0 already faces +Z toward the camera
        VRMUtils.rotateVRM0(loadedVrm);
        baseYawRef.current = loadedVrm.scene.rotation.y;
        if (userFlipRef.current) {
          loadedVrm.scene.rotation.y = baseYawRef.current + Math.PI;
        }

        const loadedEm = loadedVrm.expressionManager;
        if (loadedEm) {
          // Resolve the actual bound blink expression(s) on this VRM model
          const mainBlink = loadedEm.getExpression('blink');
          const leftBlink = loadedEm.getExpression('blinkLeft');
          const rightBlink = loadedEm.getExpression('blinkRight');
          if (mainBlink && mainBlink.binds.length > 0) {
            blinkTargets = ['blink'];
          } else if (
            (leftBlink && leftBlink.binds.length > 0) ||
            (rightBlink && rightBlink.binds.length > 0)
          ) {
            blinkTargets = [
              ...(leftBlink && leftBlink.binds.length > 0 ? ['blinkLeft'] : []),
              ...(rightBlink && rightBlink.binds.length > 0 ? ['blinkRight'] : []),
            ];
          } else {
            const customBlink = loadedEm.expressions.find(
              (expr) => expr.binds.length > 0 && /blink|eye_?close/i.test(expr.expressionName)
            );
            blinkTargets = customBlink ? [customBlink.expressionName] : [];
          }

          // Ensure morph-based blink expressions animate smoothly rather than snapping binary 0/1
          blinkTargets.forEach((name) => {
            const expr = loadedEm.getExpression(name);
            if (!expr) return;
            const hasOnlyMorphBinds = expr.binds.every((b) => 'index' in b);
            if (hasOnlyMorphBinds) {
              expr.isBinary = false;
            }
            expr.overrideLookAt = 'blend';
          });

          // Blend mood expressions cleanly with blink so eyelids neither freeze open nor over-close
          ['happy', 'sad', 'angry', 'relaxed', 'surprised'].forEach((exprName) => {
            const expr = loadedEm.getExpression(exprName);
            if (expr) {
              expr.overrideBlink = 'blend';
            }
          });
        }

        if (loadedVrm.lookAt) {
          loadedVrm.lookAt.target = lookTarget;
        }

        // Relax arms downward naturally in whichever local sign points away from head
        const leftUpper = loadedVrm.humanoid?.getNormalizedBoneNode('leftUpperArm');
        const leftLower = loadedVrm.humanoid?.getNormalizedBoneNode('leftLowerArm');
        const rightUpper = loadedVrm.humanoid?.getNormalizedBoneNode('rightUpperArm');
        loadedVrm.scene.updateMatrixWorld(true);
        let armSign = -1;
        if (leftUpper && leftLower) {
          leftUpper.getWorldPosition(_leftUpperPos);
          leftLower.getWorldPosition(_leftLowerPos);
          // In VRM normalized rig (+Z forward): left arm along +X needs negative Z rotation to drop toward -Y
          armSign = _leftLowerPos.x - _leftUpperPos.x >= 0 ? -1 : 1;
        }
        if (leftUpper) leftUpper.rotation.z = 1.18 * armSign;
        if (rightUpper) rightUpper.rotation.z = -1.18 * armSign;

        // Auto-frame camera & gaze target to avatar head height so tall or chibi models fit cleanly
        loadedVrm.scene.updateMatrixWorld(true);
        const headNode = loadedVrm.humanoid?.getNormalizedBoneNode('head');
        if (headNode) {
          headNode.getWorldPosition(_headWorldPos);
          baseHeadY = _headWorldPos.y + 0.03;
          _box.setFromObject(loadedVrm.scene);
          _box.getSize(_boxSize);
          const heightScale = Math.max(0.7, Math.min(1.35, (_boxSize.y || 1.6) / 1.6));
          camera.position.set(0, baseHeadY - 0.04, 1.42 * heightScale);
          camera.lookAt(0, baseHeadY - 0.04, 0);
          lookTarget.position.set(0, baseHeadY, camera.position.z);
        }

        vrmRef.current = loadedVrm;
        scene.add(loadedVrm.scene);
        setLoading(false);
      },
      undefined,
      () => {
        if (disposed) return;
        setError('Could not load this .vrm file. Verify it is a VRM 0.x or 1.0 model.');
        setLoading(false);
      }
    );

    const handleResize = () => {
      if (!container) return;
      const w = container.clientWidth || 1;
      const h = container.clientHeight || 1;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };

    const handlePointerMove = (e: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
      pointerRef.current = {x: nx * 0.45, y: -ny * 0.25};
    };

    const resizeObs = new ResizeObserver(handleResize);
    resizeObs.observe(container);
    window.addEventListener('pointermove', handlePointerMove, {passive: true});

    const animate = () => {
      frameId = requestAnimationFrame(animate);
      const dt = Math.min(clock.getDelta(), 0.05);
      const t = clock.elapsedTime;
      const vrm = vrmRef.current;

      lookTarget.position.x += (pointerRef.current.x - lookTarget.position.x) * Math.min(1, dt * 6);
      lookTarget.position.y +=
        (baseHeadY + pointerRef.current.y - lookTarget.position.y) * Math.min(1, dt * 6);

      if (vrm) {
        const em = vrm.expressionManager;

        // Balanced acoustic-formant viseme lip-sync (capped total weight so upper lip/nose never distort)
        const shape = speechShapeRef.current;
        const rawJaw = shape ? shape.jaw : audioRef.current;
        const activeSpeech = isSpeakingRef.current && rawJaw > 0.025;
        const energy = activeSpeech ? Math.min(0.62, Math.pow(rawJaw, 0.88) * 0.62) : 0;
        const spread = activeSpeech && shape ? shape.spread : 0;
        const round = activeSpeech && shape ? shape.round : 0;

        const hasIh = (em?.getExpression('ih')?.binds?.length ?? 0) > 0;
        const hasEe = (em?.getExpression('ee')?.binds?.length ?? 0) > 0;
        const hasOu = (em?.getExpression('ou')?.binds?.length ?? 0) > 0;
        const hasOh = (em?.getExpression('oh')?.binds?.length ?? 0) > 0;

        let wAa = energy * (0.62 + 0.35 * (1 - Math.max(spread, round)));
        let wIh = hasIh ? energy * spread * 0.55 : 0;
        let wEe = hasEe ? energy * spread * 0.25 : 0;
        let wOh = hasOh ? energy * round * 0.55 : 0;
        let wOu = hasOu ? energy * round * 0.30 : 0;

        const sum = wAa + wIh + wEe + wOh + wOu;
        if (sum > 0.62) {
          const norm = 0.62 / sum;
          wAa *= norm;
          wIh *= norm;
          wEe *= norm;
          wOh *= norm;
          wOu *= norm;
        }

        const mouthRate = Math.min(1, dt * (energy > visemeWeights.aa ? 26 : 18));
        visemeWeights.aa += (wAa - visemeWeights.aa) * mouthRate;
        visemeWeights.ih += (wIh - visemeWeights.ih) * mouthRate;
        visemeWeights.ee += (wEe - visemeWeights.ee) * mouthRate;
        visemeWeights.oh += (wOh - visemeWeights.oh) * mouthRate;
        visemeWeights.ou += (wOu - visemeWeights.ou) * mouthRate;

        if (em) {
          em.setValue('aa', visemeWeights.aa);
          if (hasIh) em.setValue('ih', visemeWeights.ih);
          if (hasEe) em.setValue('ee', visemeWeights.ee);
          if (hasOh) em.setValue('oh', visemeWeights.oh);
          if (hasOu) em.setValue('ou', visemeWeights.ou);
        }

        // Smooth, readable 3D human blink (~105ms close, 42ms closed hold, ~160ms soft ease-out open)
        if (blinkPhase === 'idle') {
          blinkTimer -= dt;
          if (blinkTimer <= 0) {
            blinkPhase = 'closing';
          }
        } else if (blinkPhase === 'closing') {
          blinkVal = Math.min(1, blinkVal + dt * 9.5);
          if (blinkVal >= 1) {
            blinkPhase = 'hold';
            blinkTimer = 0.042;
          }
        } else if (blinkPhase === 'hold') {
          blinkTimer -= dt;
          if (blinkTimer <= 0) {
            blinkPhase = 'opening';
          }
        } else if (blinkPhase === 'opening') {
          blinkVal = Math.max(0, blinkVal - dt * 6.2);
          if (blinkVal <= 0) {
            blinkPhase = 'idle';
            blinkTimer = 3.2 + Math.random() * 3.0;
          }
        }
        const easedBlink =
          blinkPhase === 'opening'
            ? 1 - Math.pow(1 - blinkVal, 1.85)
            : blinkVal * blinkVal * (3 - 2 * blinkVal);

        // Keep mood expression steady & subtle so cheeks/nose never twitch with blinks
        const activeExpression = MOOD_STYLES[moodRef.current]?.vrmMood ?? 'neutral';
        ['happy', 'sad', 'angry', 'relaxed', 'surprised'].forEach((expr) => {
          const baseWeight = expr === 'happy' || expr === 'relaxed' ? 0.12 : 0.15;
          const target = expr === activeExpression ? baseWeight : 0;
          const prev = em?.getValue(expr) ?? 0;
          em?.setValue(expr, prev + (target - prev) * Math.min(1, dt * 6));
        });

        if (em) {
          blinkTargets.forEach((name) => {
            em.setValue(name, easedBlink);
          });
        }

        const chest = vrm.humanoid?.getNormalizedBoneNode('chest');
        const head = vrm.humanoid?.getNormalizedBoneNode('head');
        if (chest) chest.rotation.x = Math.sin(t * 1.55) * 0.015;
        if (head) {
          head.rotation.y = Math.sin(t * 0.45) * 0.035 + pointerRef.current.x * 0.18;
          head.rotation.z = Math.sin(t * 0.3) * 0.018;
        }

        vrm.update(dt);
      }

      renderer.render(scene, camera);
    };

    animate();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      resizeObs.disconnect();
      window.removeEventListener('pointermove', handlePointerMove);
      if (vrmRef.current) {
        VRMUtils.deepDispose(vrmRef.current.scene);
        vrmRef.current = null;
      }
      envTex.dispose();
      renderer.dispose();
    };
  }, [vrmObjectUrl]);

  return (
    <div className="relative h-full w-full flex items-center justify-center">
      <input
        ref={fileInputRef}
        type="file"
        accept=".vrm"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onSelectVrmFile(file);
          e.target.value = '';
        }}
      />

      {vrmObjectUrl ? (
        <>
          <div ref={mountRef} className="h-full w-full" />
          {loading && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-[#9da3b0]">
              Loading 3D avatar…
            </div>
          )}
          {error && (
            <div className="absolute inset-x-6 top-20 rounded-xl border border-amber-500/30 bg-[#12151d]/95 px-4 py-3 text-center text-sm text-[#f3d4b0]">
              {error}
            </div>
          )}
          <div className="absolute right-4 top-4 z-20 flex items-center gap-2">
            <button
              type="button"
              onClick={() => setFlipped180((prev) => !prev)}
              aria-label="Turn avatar 180 degrees"
              title="Turn avatar around"
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-white/10 bg-[#12151d]/92 px-3 text-xs font-medium text-[#f3f1ec] transition hover:border-[#e2a66e]/50 hover:text-[#e2a66e] whitespace-nowrap shrink-0"
            >
              <RotateCw className="h-3.5 w-3.5" />
              Flip 180°
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-white/10 bg-[#12151d]/92 px-3.5 text-xs font-medium text-[#f3f1ec] transition hover:border-[#e2a66e]/50 hover:text-[#e2a66e] whitespace-nowrap shrink-0"
            >
              <Upload className="h-3.5 w-3.5" />
              {vrmFileName ? 'Replace .vrm' : 'Load .vrm'}
            </button>
          </div>
        </>
      ) : (
        <div className="mx-auto flex max-w-sm flex-col items-center px-6 text-center">
          <div className="mb-5 flex h-16 w-16 items-center justify-center rounded-2xl border border-white/10 bg-[#12151d] text-[#e2a66e]">
            <Upload className="h-7 w-7" />
          </div>
          <h3 className="font-display text-2xl font-medium tracking-tight text-[#f3f1ec] text-balance">
            Load your own 3D avatar
          </h3>
          <p className="mt-2.5 text-sm leading-relaxed text-[#9da3b0]">
            Select any .vrm character file from your phone or computer. It stays completely on
            your device with live blinking, eye contact, and voice lip-sync.
          </p>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="mt-6 inline-flex min-h-[46px] items-center justify-center gap-2 rounded-xl bg-[#e2a66e] px-6 text-sm font-semibold text-[#110e0a] transition hover:bg-[#eab582] active:scale-[0.98] whitespace-nowrap shrink-0"
          >
            Choose .vrm file
          </button>
        </div>
      )}
    </div>
  );
}
