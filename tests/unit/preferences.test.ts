import { describe, expect, it } from 'vitest';
import { normalizePreferences, reorderPinned } from '../../src/main/preferences';
import { assetPath } from '../../src/main/assets';
import path from 'node:path';

describe('preferencias sin secretos', () => {
  it('usa tema oscuro y particiones persistentes por defecto', () => {
    expect(normalizePreferences(null)).toEqual({ theme: 'dark', remember: { huly: true, n8n: true, librechat: true, portal: true, emailai: true, stirling: true, teams: true, copilot: true, outlook: true, sharepoint: true, powerautomate: true, forms: true, costeador: true, buk: true, superset: true }, pinned: ['librechat', 'copilot', 'buk', 'huly', 'superset'], desktopApps: [], customApps: [], assistantRatio: 0.27, zoom: {} });
  });
  it('acepta solo valores booleanos y temas conocidos', () => {
    expect(normalizePreferences({ theme: 'light', remember: { huly: false, n8n: 'false' }, password: 'secret' })).toEqual({ theme: 'light', remember: { ...{ huly: true, n8n: true, librechat: true, portal: true, emailai: true, stirling: true, teams: true, copilot: true, outlook: true, sharepoint: true, powerautomate: true, forms: true, costeador: true, buk: true, superset: true }, huly: false }, pinned: ['librechat', 'copilot', 'buk', 'huly', 'superset'], desktopApps: [], customApps: [], assistantRatio: 0.27, zoom: {} });
    expect(normalizePreferences({ theme: 'injected' }).theme).toBe('dark');
  });
  it('recuerda el zoom de cada app: solo apps conocidas y porcentajes válidos (el 100% no se guarda)', () => {
    expect(normalizePreferences({ zoom: { huly: 120, n8n: 100, buk: 80, evil: 150, librechat: 999, teams: 'x', copilot: 125.5, constructor: 110 } }).zoom).toEqual({ huly: 120, buk: 80 });
    expect(normalizePreferences({ zoom: 'x' }).zoom).toEqual({});
  });
  it('filtra apps fijadas inválidas y duplicadas, conservando el orden', () => {
    expect(normalizePreferences({ pinned: ['stirling', 'huly', 'stirling', 'evil', 3, 'constructor'] }).pinned).toEqual(['librechat', 'copilot', 'buk', 'stirling', 'huly']);
  });
  it('sin apps configurables quedan solo las fijas; si el campo no es una lista, el valor por defecto', () => {
    expect(normalizePreferences({ pinned: [] }).pinned).toEqual(['librechat', 'copilot', 'buk']);
    expect(normalizePreferences({ pinned: 'huly' }).pinned).toEqual(['librechat', 'copilot', 'buk', 'huly', 'superset']);
  });
  it('una instalación nueva fija AMA IA, Copilot, Buk, Huly y Superset; quien ya tiene preferencias conserva las suyas', () => {
    expect(normalizePreferences(null).pinned).toEqual(['librechat', 'copilot', 'buk', 'huly', 'superset']);
    expect(normalizePreferences({ pinned: ['portal', 'n8n'] }).pinned).toEqual(['librechat', 'copilot', 'buk', 'portal', 'n8n']);
  });
});

describe('migración de ids antiguos del catálogo', () => {
  it('metabase salió del catálogo: sus fijadas, recordar sesión y zoom pasan a superset', () => {
    const migrated = normalizePreferences({ pinned: ['portal', 'metabase', 'n8n'], remember: { metabase: false }, zoom: { metabase: 120 } });
    expect(migrated.pinned).toEqual(['librechat', 'copilot', 'buk', 'portal', 'superset', 'n8n']);
    expect(migrated.remember.superset).toBe(false);
    expect(migrated.zoom).toEqual({ superset: 120 });
    expect(JSON.stringify(migrated)).not.toContain('metabase');
  });
  it('si conviven metabase y superset gana superset, sin duplicados', () => {
    const migrated = normalizePreferences({ pinned: ['metabase', 'superset', 'huly'], remember: { metabase: false, superset: true }, zoom: { metabase: 120, superset: 90 } });
    expect(migrated.pinned).toEqual(['librechat', 'copilot', 'buk', 'superset', 'huly']);
    expect(migrated.remember.superset).toBe(true);
    expect(migrated.zoom).toEqual({ superset: 90 });
    expect(normalizePreferences({ pinned: ['superset', 'metabase'] }).pinned.filter(id => id === 'superset')).toHaveLength(1);
  });
  it('sin ids antiguos no cambia nada y los valores inválidos siguen descartándose', () => {
    expect(normalizePreferences({ pinned: ['huly'], zoom: { huly: 120 } })).toMatchObject({ pinned: ['librechat', 'copilot', 'buk', 'huly'], zoom: { huly: 120 } });
    expect(normalizePreferences({ remember: { metabase: 'no' }, zoom: { metabase: 999 } })).toMatchObject({ remember: { superset: true }, zoom: {} });
  });
});

describe('asistente AMA IA en preferencias', () => {
  it('conserva un ratio válido', () => {
    expect(normalizePreferences({ assistantRatio: 0.5 }).assistantRatio).toBe(0.5);
  });
  it('ignora sin fallar un splitService antiguo: el panel siempre es AMA IA', () => {
    for (const splitService of ['n8n', 'evil', 3, null, 'constructor']) expect(normalizePreferences({ assistantRatio: 0.5, splitService })).not.toHaveProperty('splitService');
  });
  it('ignora el splitRatio del panel lateral antiguo: el asistente abre en su tamaño por defecto', () => {
    const migrated = normalizePreferences({ splitRatio: 0.38 });
    expect(migrated.assistantRatio).toBe(0.27);
    expect(migrated).not.toHaveProperty('splitRatio');
  });
  it('vuelve al valor por defecto si son inválidos', () => {
    for (const assistantRatio of [NaN, Infinity, -1, 0, 1, 5, '0.5', null, undefined, {}]) expect(normalizePreferences({ assistantRatio }).assistantRatio).toBe(0.27);
  });
  it('acota el ratio a un rango razonable', () => {
    expect(normalizePreferences({ assistantRatio: 0.01 }).assistantRatio).toBe(0.1);
    expect(normalizePreferences({ assistantRatio: 0.99 }).assistantRatio).toBe(0.9);
  });
});

describe('apps de escritorio en preferencias', () => {
  const abs = 'C:\\Tools\\a.exe';
  it('arranca vacío', () => { expect(normalizePreferences(null).desktopApps).toEqual([]); });
  it('conserva entradas válidas y descarta forma inválida, rutas relativas y ids repetidos', () => {
    const result = normalizePreferences({ desktopApps: [
      { id: 'a', name: ' Excel ', path: abs, extra: 'x' }, { id: 'a', name: 'Dup', path: abs },
      { id: '', name: 'Sin id', path: abs }, { id: 'b', name: '', path: abs }, { id: 'c', name: 'Rel', path: 'a.exe' },
      { id: 'd', name: 'Num', path: 3 }, null, 'x',
    ] }).desktopApps;
    expect(result).toEqual([{ id: 'a', name: 'Excel', kind: 'path', path: abs }]);
  });
  it('migra entradas antiguas (sin kind) a kind path y valida las de kind aumid', () => {
    const aumid = 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App';
    const result = normalizePreferences({ desktopApps: [
      { id: 'old', name: 'Viejo', path: abs },
      { id: 'p', name: 'Ruta', kind: 'path', path: abs, aumid: 'ignorado' },
      { id: 'store', name: 'Calculadora', kind: 'aumid', aumid, path: abs },
      { id: 'bad1', name: 'Inyección', kind: 'aumid', aumid: 'foo;calc' },
      { id: 'bad2', name: 'Sin aumid', kind: 'aumid' },
      { id: 'bad3', name: 'Kind raro', kind: 'shell', path: abs },
      { id: 'bad4', name: 'Ruta como aumid', kind: 'aumid', aumid: abs },
    ] }).desktopApps;
    expect(result).toEqual([{ id: 'old', name: 'Viejo', kind: 'path', path: abs }, { id: 'p', name: 'Ruta', kind: 'path', path: abs }, { id: 'store', name: 'Calculadora', kind: 'aumid', aumid }]);
  });
  it('limita a 20 apps y exige lista', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `i${i}`, name: `n${i}`, path: abs }));
    expect(normalizePreferences({ desktopApps: many }).desktopApps).toHaveLength(20);
    expect(normalizePreferences({ desktopApps: 'x' }).desktopApps).toEqual([]);
  });
});

describe('páginas del usuario en preferencias', () => {
  const id = 'custom-0a1b2c3d-1111-2222-3333-444455556666';
  const app = { id, name: 'Wiki', url: 'https://wiki.com/' };
  it('arrancan vacías y conservan las válidas', () => {
    expect(normalizePreferences(null).customApps).toEqual([]);
    expect(normalizePreferences({ customApps: [{ ...app, url: 'https://wiki.com' }, { id: 'huly', name: 'x', url: 'https://x.com/' }] }).customApps).toEqual([app]);
  });
  it('cada app propia tiene su preferencia de recordar sesión (por defecto sí)', () => {
    expect(normalizePreferences({ customApps: [app] }).remember[id]).toBe(true);
    expect(normalizePreferences({ customApps: [app], remember: { [id]: false } }).remember[id]).toBe(false);
  });
  it('fijadas aceptan ids propios existentes', () => {
    const result = normalizePreferences({ customApps: [app], pinned: ['huly', id], splitService: id });
    expect(result.pinned).toEqual(['librechat', 'copilot', 'buk', 'huly', id]);
  });
  it('descarta ids desconocidos (también custom borradas) en fijadas y recordar', () => {
    const ghost = 'custom-ffffffff-0000-0000-0000-000000000000';
    const result = normalizePreferences({ customApps: [app], pinned: [ghost, id, 'evil'], remember: { [ghost]: false, [id]: false, evil: false } });
    expect(result.pinned).toEqual(['librechat', 'copilot', 'buk', id]);
    expect(Object.keys(result.remember)).toEqual(['huly', 'n8n', 'librechat', 'portal', 'emailai', 'stirling', 'teams', 'copilot', 'outlook', 'sharepoint', 'powerautomate', 'forms', 'costeador', 'buk', 'superset', id]);
  });
  it('Teams es una app global: se puede fijar y recordar', () => {
    expect(normalizePreferences({ pinned: ['teams'], remember: { teams: false } })).toMatchObject({ pinned: ['librechat', 'copilot', 'buk', 'teams'], remember: { teams: false } });
  });
});

describe('apps de Microsoft 365 en preferencias', () => {
  const group = ['teams', 'copilot', 'outlook', 'sharepoint', 'powerautomate', 'forms'];
  it('las demás apps de Microsoft no se fijan por defecto', () => {
    const pinned = normalizePreferences({ pinned: [] }).pinned;
    for (const id of ['outlook', 'sharepoint', 'powerautomate', 'forms', 'teams']) expect(pinned).not.toContain(id);
  });
  it('recordar sesión es común al grupo: basta un miembro en false para que todos lo estén', () => {
    const off = normalizePreferences({ remember: { forms: false } }).remember;
    for (const id of group) expect(off[id], id).toBe(false);
    expect(off.huly).toBe(true);
    const on = normalizePreferences({ remember: { outlook: true } }).remember;
    for (const id of group) expect(on[id], id).toBe(true);
  });
});

describe('apps fijas (LibreChat, Copilot, Buk)', () => {
  const fixed = ['librechat', 'copilot', 'buk'];
  it('siempre van primero y en ese orden, aunque las preferencias guardadas digan otra cosa', () => {
    expect(normalizePreferences(null).pinned.slice(0, 3)).toEqual(fixed);
    expect(normalizePreferences({ pinned: ['copilot', 'huly', 'buk', 'librechat'] }).pinned).toEqual([...fixed, 'huly']);
  });
  it('no se pueden quitar: si faltan se vuelven a fijar', () => {
    expect(normalizePreferences({ pinned: ['huly', 'n8n'] }).pinned).toEqual([...fixed, 'huly', 'n8n']);
  });
  it('el resto conserva el orden elegido por el usuario', () => {
    expect(normalizePreferences({ pinned: ['stirling', 'buk', 'portal'] }).pinned).toEqual([...fixed, 'stirling', 'portal']);
  });
  it('ya no guarda seenCatalog (preferencias antiguas lo descartan)', () => {
    expect(normalizePreferences({ seenCatalog: ['copilot'] })).not.toHaveProperty('seenCatalog');
  });
});

describe('reordenar apps fijadas', () => {
  const current = ['librechat', 'copilot', 'buk', 'portal', 'huly', 'n8n'];
  it('acepta otro orden de las mismas apps; las fijas siguen primero y en su orden', () => {
    expect(reorderPinned(current, ['librechat', 'copilot', 'buk', 'n8n', 'portal', 'huly'])).toEqual(['librechat', 'copilot', 'buk', 'n8n', 'portal', 'huly']);
    expect(reorderPinned(current, ['huly', 'buk', 'librechat', 'portal', 'copilot', 'n8n'])).toEqual(['librechat', 'copilot', 'buk', 'huly', 'portal', 'n8n']);
  });
  it('rechaza listas que no son una permutación de las fijadas actuales', () => {
    for (const bad of [null, 'huly', {}, [...current, 'stirling'], current.slice(1), [...current.slice(0, -1), 'portal'], [...current, 3], current.map((id, i) => i === 5 ? 'evil' : id)]) {
      expect(() => reorderPinned(current, bad), JSON.stringify(bad)).toThrow('Orden inválido');
    }
  });
});

describe('recursos del shell', () => {
  const root = path.resolve('dist/renderer');
  it('resuelve solamente recursos locales del host bundle', () => {
    expect(assetPath('app://bundle/index.html', root)).toBe(path.join(root, 'index.html'));
    expect(assetPath('app://bundle/assets/main.css', root)).toBe(path.join(root, 'assets/main.css'));
  });
  it('rechaza host ajeno, protocolo ajeno y traversal codificado', () => {
    for (const url of ['app://evil/index.html', 'https://bundle/index.html', 'app://bundle/%2e%2e%2fsecret', 'app://bundle/%2e%2e%5csecret', 'app://bundle/%00', 'app://bundle/C:%5csecret']) {
      expect(assetPath(url, root)).toBeNull();
    }
  });
});
