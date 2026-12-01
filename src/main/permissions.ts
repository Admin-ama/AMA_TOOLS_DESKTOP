import type { Service } from '../shared/contracts';
import { groupAllows, sameServiceOrigin } from './policy';

type AppRef = Pick<Service, 'id' | 'group'> & Partial<Pick<Service, 'url' | 'custom'>>;

/** Lo que Chrome concede sin preguntar: copiar, pantalla completa, puntero y teclado bloqueados, pantalla encendida, trabajo en segundo plano, almacenamiento y elegir parlante. */
export const CHROME_DEFAULTS: ReadonlySet<string> = new Set(['clipboard-sanitized-write', 'fullscreen', 'pointerLock', 'keyboardLock', 'screen-wake-lock', 'background-sync', 'background-fetch', 'persistent-storage', 'speaker-selection']);
/** Lo que Chrome pregunta. Una app del catálogo (la elige TI) lo recibe sin preguntar; una página propia, solo el micrófono. */
export const CHROME_PROMPTS: ReadonlySet<string> = new Set(['media', 'notifications', 'clipboard-read', 'geolocation', 'idle-detection', 'window-management', 'local-fonts', 'storage-access', 'top-level-storage-access', 'local-network-access', 'local-network', 'loopback-network']);

const NONE: ReadonlySet<string> = new Set();
const CATALOG: ReadonlySet<string> = new Set([...CHROME_DEFAULTS, ...CHROME_PROMPTS]);
const CUSTOM: ReadonlySet<string> = new Set([...CHROME_DEFAULTS, 'media']);
const MEDIA_TYPES: ReadonlySet<string> = new Set(['audio', 'video']);

/** Permisos que puede recibir una app. Lo que no está (dispositivos USB/HID/serie, MIDI, abrir otros programas…) se deniega, como haría Chrome sin un selector. */
export function permissionsFor(service: AppRef | undefined): ReadonlySet<string> {
  if (!service) return NONE;
  return service.custom ? CUSTOM : CATALOG;
}

/** Micrófono y cámara: solo desde una vista (no un service worker); una página propia, solo micrófono. */
function mediaAllowed(service: AppRef, mediaTypes: readonly string[] | undefined): boolean {
  if (!service.id || !mediaTypes?.length) return false;
  return mediaTypes.every(type => service.custom ? type === 'audio' : MEDIA_TYPES.has(type));
}

/**
 * Se concede lo de permissionsFor solo si quien lo pide es un origen permitido del grupo (o, fuera del grupo, el propio origen de la app).
 * `mediaTypes`: lo que pide un `media` (petición: `mediaTypes`; comprobación: `mediaType`).
 */
export function permissionAllowed(service: AppRef | undefined, permission: string, requestingUrl: string | undefined, mediaTypes?: readonly string[]): boolean {
  if (!requestingUrl || !service || !permissionsFor(service).has(permission)) return false;
  if (permission === 'media' && !mediaAllowed(service, mediaTypes)) return false;
  return service.group ? groupAllows(requestingUrl, service.group) : !!service.url && sameServiceOrigin(requestingUrl, service as Service);
}

/** Las apps detectan Electron por el UA y cambian (Microsoft lo rechaza; Huly se cree su app de escritorio): sin el token de la app ni `Electron/x.y.z` es el de Chrome. */
export function sanitizeUserAgent(userAgent: string): string {
  return userAgent
    .replace(/\s+Electron\/[\d.]+/g, '')
    .replace(/(Gecko\))\s+(?!Chrome\/)(?:[^/)]+\/[\d.]+\s+)+(?=Chrome\/)/, '$1 ');
}
