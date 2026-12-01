import { describe, expect, it } from 'vitest';
import { assistantPrompt, assistantChatUrl, NAME_ONLY_APPS } from '../../src/main/policy';

const app = { id: 'huly', name: 'Huly Workspace' };

describe('contexto del asistente AMA IA', () => {
  it('describe la app, la página y su dirección, con un espacio final para escribir la pregunta', () => {
    expect(assistantPrompt(app, 'Proyecto Alfa', 'https://huly.amatime.cl/workbench/proyecto')).toBe('Estoy en Huly Workspace, en la página «Proyecto Alfa» (https://huly.amatime.cl/workbench/proyecto). ');
  });
  it('quita query y hash de la dirección: pueden llevar códigos o tokens', () => {
    const prompt = assistantPrompt(app, 'Inicio', 'https://huly.amatime.cl/a/b?code=SECRETO&token=x#access_token=otro');
    expect(prompt).toContain('(https://huly.amatime.cl/a/b)');
    expect(prompt).not.toMatch(/SECRETO|token|access_token|\?|#/);
  });
  it('conserva el puerto en el origen', () => {
    expect(assistantPrompt(app, 'x', 'https://172.16.8.73:5443/ruta?q=1')).toContain('(https://172.16.8.73:5443/ruta)');
  });
  it('trunca títulos largos a unos 150 caracteres', () => {
    const prompt = assistantPrompt(app, 'T'.repeat(400), 'https://huly.amatime.cl/');
    const title = /«(.*)»/.exec(prompt)![1];
    expect(title.length).toBeLessThanOrEqual(151);
    expect(title.startsWith('T'.repeat(150))).toBe(true);
  });
  it('sin título usa solo la app y la dirección', () => {
    for (const title of [undefined, '', '   ']) expect(assistantPrompt(app, title, 'https://huly.amatime.cl/x?y=1')).toBe('Estoy en Huly Workspace (https://huly.amatime.cl/x). ');
  });
  it('sin dirección usa el título; sin ninguno, solo la app', () => {
    expect(assistantPrompt(app, 'Inicio', undefined)).toBe('Estoy en Huly Workspace, en la página «Inicio». ');
    expect(assistantPrompt(app, undefined, undefined)).toBe('Estoy en Huly Workspace. ');
    expect(assistantPrompt(app, undefined, 'about:blank')).toBe('Estoy en Huly Workspace. ');
    expect(assistantPrompt(app, undefined, 'no es una url')).toBe('Estoy en Huly Workspace. ');
  });
  it('apps sensibles: solo el nombre, sin título ni dirección', () => {
    expect(NAME_ONLY_APPS).toContain('buk');
    expect(assistantPrompt({ id: 'buk', name: 'Buk' }, 'Liquidación de sueldo de Juan', 'https://amatime.buk.cl/remuneraciones/1')).toBe('Estoy en Buk. ');
  });
  it('arma /c/new con el texto en ?prompt= y sin submit', () => {
    const prompt = 'Estoy en Huly, en la página «Reunión & plan: 100% ñandú?» (https://h.cl/a). ';
    const url = new URL(assistantChatUrl('https://172.16.8.73/', prompt));
    expect(url.origin).toBe('https://172.16.8.73');
    expect(url.pathname).toBe('/c/new');
    expect(url.searchParams.get('prompt')).toBe(prompt);
    expect(url.searchParams.has('submit')).toBe(false);
    expect([...url.searchParams.keys()]).toEqual(['prompt']);
  });
  it('respeta una ruta base en la dirección de AMA IA', () => {
    expect(new URL(assistantChatUrl('https://host.cl/ia/', 'hola ')).pathname).toBe('/ia/c/new');
  });
});
