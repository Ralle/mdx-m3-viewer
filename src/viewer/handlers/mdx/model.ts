
import Bounds from '../../bounds';
import Parser from '../../../parsers/mdlx/model';
import Sequence from './sequence';
import { HandlerResourceData } from '../../handlerresource';
import Model from '../../model';
import Texture from '../../texture';
import mdxHandler from './handler';
import TextureAnimation from './textureanimation';
import Layer from './layer';
import Material from './material';
import GeosetAnimation from './geosetanimation';
import replaceableIds from './replaceableids';
import Bone from './bone';
import Light from './light';
import Helper from './helper';
import Attachment from './attachment';
import ParticleEmitterObject from './particleemitterobject';
import ParticleEmitter2Object from './particleemitter2object';
import RibbonEmitterObject from './ribbonemitterobject';
import Camera from './camera';
import EventObjectEmitterObject from './eventobjectemitterobject';
import CollisionShape from './collisionshape';
import setupGeosets from './setupgeosets';
import setupGroups from './setupgroups';
import BatchGroup from './batchgroup';
import EmitterGroup from './emittergroup';
import GenericObject from './genericobject';
import { Batch } from './batch';
import Geoset from './geoset';
import MdxModelInstance from './modelinstance';
import MdxTexture from './texture';

/**
 * The corners of an axis aligned box.
 */
interface VisibleExtent {
  min: Float32Array;
  max: Float32Array;
}

/**
 * The bounds of the geosets that can be seen, or null if there are none.
 *
 * Some Reforged models have an invisible box around them that is up to billions of units wide,
 * which their extent includes. Such an extent is useless for framing or culling.
 */
function getVisibleExtent(parser: Parser): VisibleExtent | null {
  const min = new Float32Array(3).fill(Infinity);
  const max = new Float32Array(3).fill(-Infinity);

  for (const geoset of parser.geosets) {
    const material = parser.materials[geoset.materialId];
    const visible = material && material.layers.some((layer) => layer.alpha > 0 || layer.animations.some((animation) => animation.name === 'KMTA'));

    if (visible) {
      const vertices = geoset.vertices;

      for (let i = 0, l = vertices.length; i < l; i++) {
        const axis = i % 3;

        if (Number.isFinite(vertices[i])) {
          min[axis] = Math.min(min[axis], vertices[i]);
          max[axis] = Math.max(max[axis], vertices[i]);
        }
      }
    }
  }

  if (min[0] === Infinity) {
    return null;
  }

  return { min, max };
}

/**
 * Load an MDX buffer as version 800 regardless of the version it claims to be.
 * Returns null if it can't be read as such.
 */
function loadAsClassic(buffer: ArrayBuffer | string): Parser | null {
  if (typeof buffer === 'string') {
    return null;
  }

  const bytes = new Uint8Array(buffer).slice();

  // MDLX, VERS, chunk size, version.
  if (bytes[4] !== 0x56 || bytes[5] !== 0x45 || bytes[6] !== 0x52 || bytes[7] !== 0x53) {
    return null;
  }

  new DataView(bytes.buffer).setUint32(12, 800, true);

  const parser = new Parser();

  try {
    parser.load(bytes);
  } catch (e) {
    return null;
  }

  return parser;
}

/**
 * An MDX model.
 */
export default class MdxModel extends Model {
  reforged = false;
  hd = false;
  solverParams: { reforged?: boolean, hd?: boolean } = {};
  name = '';
  sequences: Sequence[] = [];
  globalSequences: number[] = [];
  materials: Material[] = [];
  layers: Layer[] = [];
  textures: MdxTexture[] = [];
  textureAnimations: TextureAnimation[] = [];
  geosets: Geoset[] = [];
  geosetAnimations: GeosetAnimation[] = [];
  bones: Bone[] = [];
  lights: Light[] = [];
  helpers: Helper[] = [];
  attachments: Attachment[] = [];
  pivotPoints: Float32Array[] = [];
  /**
   * The box around the geosets that can be seen, measured from their vertices.
   * Unlike the bounds, which come from the file and are often zero or far off.
   */
  visibleExtent: VisibleExtent | null = null;
  particleEmitters: ParticleEmitterObject[] = [];
  particleEmitters2: ParticleEmitter2Object[] = [];
  ribbonEmitters: RibbonEmitterObject[] = [];
  cameras: Camera[] = [];
  eventObjects: EventObjectEmitterObject[] = [];
  collisionShapes: CollisionShape[] = [];
  hasLayerAnims = false;
  hasGeosetAnims = false;
  batches: Batch[] = [];
  genericObjects: GenericObject[] = [];
  sortedGenericObjects: GenericObject[] = [];
  hierarchy: number[] = [];
  opaqueGroups: BatchGroup[] = [];
  translucentGroups: (BatchGroup | EmitterGroup)[] = [];
  arrayBuffer: WebGLBuffer | null = null;
  elementBuffer: WebGLBuffer | null = null;
  skinDataType = 0;
  bytesPerSkinElement = 1;

  constructor(bufferOrParser: ArrayBuffer | string | Parser, resourceData: HandlerResourceData) {
    super(resourceData);

    let parser;

    if (bufferOrParser instanceof Parser) {
      parser = bufferOrParser;
    } else {
      parser = new Parser();

      try {
        parser.load(bufferOrParser);
      } catch (e) {
        // Some old models have a made up version, and are really version 800.
        const classicParser = parser.version > 800 ? loadAsClassic(bufferOrParser) : null;

        if (classicParser) {
          parser = classicParser;
        }

        // If we get here, the parser failed to load.
        // It still may have loaded enough data to support rendering though!
        // I have encountered a model that is missing data, but still works in-game.
        // So just let the code continue.
        // If the handler manages to load the model, nothing happened.
        // If critical data is missing, it will fail and throw its own exception.
      }
    }

    const viewer = this.viewer;
    const pathSolver = this.pathSolver;
    const solverParams = this.solverParams;
    const reforged = parser.version > 800;
    const texturesExt = reforged ? '.dds' : '.blp';
    let hasTeamColors = false;

    this.reforged = reforged;
    this.name = parser.name;

    // Initialize the bounds.
    const extent = parser.extent;
    this.bounds.fromExtents(extent.min, extent.max);

    this.visibleExtent = getVisibleExtent(parser);

    if (this.visibleExtent) {
      const visibleBounds = new Bounds();

      visibleBounds.fromExtents(this.visibleExtent.min, this.visibleExtent.max);

      if (visibleBounds.r * 10 < this.bounds.r) {
        this.bounds = visibleBounds;
      }
    }

    // Sequences
    for (const sequence of parser.sequences) {
      this.sequences.push(new Sequence(sequence));
    }

    // Global sequences
    for (const globalSequence of parser.globalSequences) {
      this.globalSequences.push(globalSequence);
    }

    // Texture animations
    for (const textureAnimation of parser.textureAnimations) {
      this.textureAnimations.push(new TextureAnimation(this, textureAnimation));
    }

    // Materials
    let layerId = 0;
    for (const material of parser.materials) {
      const layers = [];

      // Pre-1100 the HD-ness of a material is signalled by its shader string.
      let isHd = material.shader === 'Shader_HD_DefaultUnit';

      for (const layer of material.layers) {
        if (layer.textures.length) {
          // Version 1100 merged the HD layers of a material into a single layer that carries every texture slot.
          // The layer's shader type is 0 for SD and 1 for HD, and the HD slots follow ShaderTextureTypeHD:
          // 0 Diffuse, 1 Normal, 2 ORM, 3 Emissive, 4 TeamColor, 5 Reflections.
          if (layer.shaderTypeId === 1) {
            isHd = true;

            const slotTextureIds = [-1, -1, -1, -1, -1, -1];

            // A texture's slot is its position. The stored type can't be trusted: it's 0 for animated textures.
            for (let slot = 0; slot < Math.min(layer.textures.length, slotTextureIds.length); slot++) {
              slotTextureIds[slot] = layer.textures[slot].id;
            }

            // Expand into one handler layer per slot, so the HD render path sees the same shape as a pre-1100 HD material.
            for (let slot = 0; slot < slotTextureIds.length; slot++) {
              const vLayer = new Layer(this, layer, layerId++, material.priorityPlane, slotTextureIds[slot]);

              layers.push(vLayer);
              this.layers.push(vLayer);
            }
          } else {
            // An SD material in a 1100 model - only the diffuse slot is used.
            const vLayer = new Layer(this, layer, layerId++, material.priorityPlane, layer.textures[0].id);

            layers.push(vLayer);
            this.layers.push(vLayer);
          }
        } else {
          const vLayer = new Layer(this, layer, layerId++, material.priorityPlane);

          layers.push(vLayer);
          this.layers.push(vLayer);
        }
      }

      this.materials.push(new Material(this, material.shader, layers, isHd));

      if (isHd) {
        this.hd = true;
      }
    }

    if (reforged) {
      solverParams.reforged = true;
    }

    if (this.hd) {
      solverParams.hd = true;

      // mdxHandler.loadEnv(viewer);
    }

    // Textures.
    const textures = parser.textures;
    for (let i = 0, l = textures.length; i < l; i++) {
      const texture = textures[i];
      let path = texture.path;
      const replaceableId = texture.replaceableId;
      const wrapMode = texture.wrapMode;

      if (path === '' && replaceableId !== 0) {
        path = `ReplaceableTextures\\${replaceableIds[replaceableId]}${texturesExt}`;
      }

      // Also when the texture names a file: the replaceable id decides what is
      // drawn, so the team textures are looked up either way.
      if (replaceableId === 1 || replaceableId === 2) {
        hasTeamColors = true;
      }

      const mdxTexture = new MdxTexture(replaceableId, wrapMode);

      viewer.load(path, pathSolver, solverParams)
        .then((texture) => {
          if (texture) {
            mdxTexture.texture = <Texture>texture;
          }
        });

      this.textures[i] = mdxTexture;
    }

    // Geoset animations
    for (const geosetAnimation of parser.geosetAnimations) {
      this.geosetAnimations.push(new GeosetAnimation(this, geosetAnimation));
    }

    this.pivotPoints = parser.pivotPoints;

    // Tracks the IDs of all generic objects.
    let objectId = 0;

    // Bones
    for (const bone of parser.bones) {
      this.bones.push(new Bone(this, bone, objectId++));
    }

    // Lights
    for (const light of parser.lights) {
      this.lights.push(new Light(this, light, objectId++));
    }

    // Helpers
    for (const helper of parser.helpers) {
      this.helpers.push(new Helper(this, helper, objectId++));
    }

    // Attachments
    for (const attachment of parser.attachments) {
      this.attachments.push(new Attachment(this, attachment, objectId++));
    }

    // Particle emitters
    for (const particleEmitter of parser.particleEmitters) {
      this.particleEmitters.push(new ParticleEmitterObject(this, particleEmitter, objectId++));
    }

    // Particle emitters 2
    for (const particleEmitter2 of parser.particleEmitters2) {
      const emitter = new ParticleEmitter2Object(this, particleEmitter2, objectId++);

      this.particleEmitters2.push(emitter);

      if (emitter.teamColored) {
        hasTeamColors = true;
      }
    }

    // Ribbon emitters
    for (const ribbonEmitter of parser.ribbonEmitters) {
      this.ribbonEmitters.push(new RibbonEmitterObject(this, ribbonEmitter, objectId++));
    }

    // Cameras
    for (const camera of parser.cameras) {
      this.cameras.push(new Camera(this, camera));
    }

    // Event objects
    for (const eventObject of parser.eventObjects) {
      this.eventObjects.push(new EventObjectEmitterObject(this, eventObject, objectId++));
    }

    // Collision shapes
    for (const collisionShape of parser.collisionShapes) {
      this.collisionShapes.push(new CollisionShape(this, collisionShape, objectId++));
    }

    // One array for all generic objects.
    this.genericObjects.push(...this.bones, ...this.lights, ...this.helpers, ...this.attachments, ...this.particleEmitters, ...this.particleEmitters2, ...this.ribbonEmitters, ...this.eventObjects, ...this.collisionShapes);

    // Geosets
    setupGeosets(this, parser.geosets);

    // Render groups.
    setupGroups(this);

    // Creates the sorted indices array of the generic objects.
    this.setupHierarchy(-1);

    // Keep a sorted array.
    for (let i = 0, l = this.genericObjects.length; i < l; i++) {
      this.sortedGenericObjects[i] = this.genericObjects[this.hierarchy[i]];
    }

    // Lazy loading team colors.
    if (hasTeamColors) {
      mdxHandler.loadTeamTextures(viewer);
    }
  }

  addInstance(): MdxModelInstance {
    return new MdxModelInstance(this);
  }

  setupHierarchy(parent: number): void {
    for (let i = 0, l = this.genericObjects.length; i < l; i++) {
      const object = this.genericObjects[i];

      if (object.parentId === parent) {
        this.hierarchy.push(i);

        this.setupHierarchy(object.objectId);
      }
    }
  }
}
