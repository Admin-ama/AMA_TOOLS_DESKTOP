import { describe, expect, it } from 'vitest';
import { SERVICES, customService } from '../../src/main/policy';
import { CHROME_DEFAULTS, CHROME_PROMPTS, permissionAllowed, permissionsFor, sanitizeUserAgent } from '../../src/main/permissions';

const svc = (id: string) => SERVICES.find(s => s.id === id)!;
const teams = svc('teams');
const origins = ['https://teams.microsoft.com/v2/', 'https://teams.cloud.microsoft/', 'https://eu.teams.microsoft.com/', 'https://outlook.office.com/mail/', 'https://m365.cloud.microsoft/', 'https://amatime.sharepoint.com/', 'https://forms.cloud.microsoft/'];
const INTERNAL = ['huly', 'n8n', 'librechat', 'stirling', 'superset'];
const wiki = customService({ id: 'custom-0a1b2c3d-aaaa', name: 'Wiki', url: 'https://wiki.com/' });
/** Origen desde el que pide cada app: el suyo (las del grupo Microsoft, cualquiera del grupo). */
const own = (service: { url: string }) => service.url;
/** Lo que Chrome bloquea o solo da con un selector de dispositivo que la app no tiene. */
const NEVER = ['hid', 'usb', 'serial', 'midi', 'midiSysex', 'nfc', 'ar', 'vr', 'hand-tracking', 'display-capture', 'openExternal', 'automatic-fullscreen', 'periodic-background-sync', 'captured-surface-control', 'deprecated-sync-clipboard-read', 'unknown', ''];

describe('permisos como en Chrome', () => {
  it('todas las apps, también las páginas propias, reciben lo que Chrome concede sin preguntar', () => {
    expect([...CHROME_DEFAULTS].sort()).toEqual(['background-fetch', 'background-sync', 'clipboard-sanitized-write', 'fullscreen', 'keyboardLock', 'persistent-storage', 'pointerLock', 'screen-wake-lock', 'speaker-selection']);
    for (const service of [...SERVICES, wiki]) for (const permission of CHROME_DEFAULTS) expect(permissionAllowed(service, permission, own(service)), service.id + ' ' + permission).toBe(true);
  });
  it('las apps del catálogo reciben además lo que Chrome pregunta: cámara, avisos, leer el portapapeles, ubicación, red local…', () => {
    expect([...CHROME_PROMPTS].sort()).toEqual(['clipboard-read', 'geolocation', 'idle-detection', 'local-fonts', 'local-network', 'local-network-access', 'loopback-network', 'media', 'notifications', 'storage-access', 'top-level-storage-access', 'window-management']);
    for (const service of SERVICES) {
      for (const permission of [...CHROME_PROMPTS].filter(p => p !== 'media')) expect(permissionAllowed(service, permission, own(service)), service.id + ' ' + permission).toBe(true);
      for (const types of [['audio'], ['video'], ['audio', 'video']]) expect(permissionAllowed(service, 'media', own(service), types), service.id + ' ' + types.join()).toBe(true);
      expect([...permissionsFor(service)].sort(), service.id).toEqual([...CHROME_DEFAULTS, ...CHROME_PROMPTS].sort());
    }
  });
  it('una página propia solo recibe además el micrófono (Chrome preguntaría el resto)', () => {
    expect([...permissionsFor(wiki)].sort()).toEqual([...CHROME_DEFAULTS, 'media'].sort());
    expect(permissionAllowed(wiki, 'media', own(wiki), ['audio'])).toBe(true);
    for (const types of [['video'], ['audio', 'video']]) expect(permissionAllowed(wiki, 'media', own(wiki), types), types.join()).toBe(false);
    for (const permission of [...CHROME_PROMPTS].filter(p => p !== 'media')) expect(permissionAllowed(wiki, permission, own(wiki)), permission).toBe(false);
  });
  it('nadie recibe dispositivos, captura de pantalla ni lo que Chrome bloquea', () => {
    for (const service of [...SERVICES, wiki]) for (const permission of NEVER) expect(permissionAllowed(service, permission, own(service)), service.id + ' ' + permission).toBe(false);
  });
  it('el micrófono y la cámara solo se piden desde una vista y con tipos conocidos', () => {
    for (const types of [['unknown'], ['audio', 'screen'], [], undefined]) expect(permissionAllowed(svc('huly'), 'media', own(svc('huly')), types), String(types)).toBe(false);
    // Sin vista asociada (service worker): avisos y copiar sí (push de Outlook), micrófono no.
    const worker = { id: '', group: 'microsoft' as const };
    expect(permissionAllowed(worker, 'media', origins[3], ['audio'])).toBe(false);
    expect(permissionAllowed(worker, 'notifications', origins[3])).toBe(true);
    expect(permissionAllowed(worker, 'clipboard-sanitized-write', origins[3])).toBe(true);
    // El service worker de una página propia sigue sin lo que Chrome preguntaría.
    expect(permissionAllowed({ id: '', url: wiki.url, custom: true }, 'notifications', own(wiki))).toBe(false);
    expect(permissionAllowed({ id: '', url: svc('huly').url }, 'notifications', own(svc('huly')))).toBe(true);
  });
  it('las apps del grupo Microsoft piden desde cualquier origen permitido del grupo', () => {
    for (const service of SERVICES.filter(s => s.group)) for (const origin of origins) {
      expect(permissionAllowed(service, 'notifications', origin), service.id + ' ' + origin).toBe(true);
      expect(permissionAllowed(service, 'media', origin, ['audio', 'video']), service.id + ' ' + origin).toBe(true);
    }
  });
  it('deniega todo si quien lo pide no es un origen permitido del grupo', () => {
    for (const origin of ['https://evil.com/', 'http://teams.microsoft.com/', 'https://teams.microsoft.com.attacker.com/', 'https://evil-office.com/', 'https://othertenant.sharepoint.com/', 'https://user:pw@teams.microsoft.com/', 'http://127.0.0.1:9000/teams', 'not a url', '', undefined]) {
      expect(permissionAllowed(teams, 'media', origin as string, ['audio']), String(origin)).toBe(false);
      expect(permissionAllowed(svc('outlook'), 'notifications', origin as string), String(origin)).toBe(false);
      expect(permissionAllowed(teams, 'clipboard-sanitized-write', origin as string), String(origin)).toBe(false);
    }
  });
  it('fuera del grupo, solo desde el propio origen de la app', () => {
    for (const service of [...SERVICES.filter(s => !s.group), wiki]) {
      for (const origin of ['https://evil.com/', 'http://172.16.8.74:5678/', 'https://172.16.8.73:9999/', undefined]) {
        expect(permissionAllowed(service, 'clipboard-sanitized-write', origin as string), service.id + origin).toBe(false);
        expect(permissionAllowed(service, 'media', origin as string, ['audio']), service.id + origin).toBe(false);
      }
    }
    for (const id of INTERNAL) expect(permissionAllowed(svc(id), 'clipboard-read', svc(id).url + 'c/agentes'), id).toBe(true);
    const lan = customService({ id: 'custom-0a1b2c3d-bbbb', name: 'Interna', url: 'https://172.16.8.20/' });
    expect(permissionAllowed(lan, 'clipboard-sanitized-write', 'https://172.16.8.20/x')).toBe(true);
    expect(permissionAllowed(lan, 'clipboard-sanitized-write', 'https://172.16.8.21/x')).toBe(false);
  });
  it('sin app no hay ningún permiso', () => {
    expect(permissionsFor(undefined).size).toBe(0);
    expect(permissionAllowed(undefined, 'clipboard-sanitized-write', origins[0])).toBe(false);
  });
});

describe('sanitizeUserAgent', () => {
  const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.7680.0 Safari/537.36';
  const electron = (app: string) => chrome.replace('Chrome/', `${app} Chrome/`).replace('Safari', 'Electron/44.5.1 Safari');
  it('quita Electron y el token de la app', () => {
    expect(sanitizeUserAgent(electron('amatime-tools-desktop/0.3.9'))).toBe(chrome);
    expect(sanitizeUserAgent(electron('AMATIMETools/0.3.9'))).toBe(chrome);
  });
  it('deja intacto un UA que ya es de Chrome', () => { expect(sanitizeUserAgent(chrome)).toBe(chrome); });
  it('conserva el resto del UA', () => {
    const result = sanitizeUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) app/1.0.0 Chrome/146.0.0.0 Electron/44.5.1 Safari/537.36');
    expect(result).toBe('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36');
    expect(result).not.toMatch(/Electron|app\//);
  });
});
