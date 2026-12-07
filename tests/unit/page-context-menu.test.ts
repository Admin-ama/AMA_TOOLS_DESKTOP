import { describe, expect, it, vi } from 'vitest';
import { pageMenu, type PageMenuActions, type PageMenuParams } from '../../src/main/page-context-menu';

const NO_EDIT = { canUndo: false, canRedo: false, canCut: false, canCopy: false, canPaste: false, canDelete: false, canSelectAll: false, canEditRichly: false };
const ALL_EDIT = { canUndo: true, canRedo: true, canCut: true, canCopy: true, canPaste: true, canDelete: true, canSelectAll: true, canEditRichly: false };
const params = (over: Partial<PageMenuParams> = {}): PageMenuParams => ({
  isEditable: false, selectionText: '', misspelledWord: '', dictionarySuggestions: [], linkURL: '', srcURL: '', mediaType: 'none', hasImageContents: false, editFlags: NO_EDIT, ...over,
});
const actions = (): PageMenuActions => ({ replace: vi.fn(), learn: vi.fn(), undo: vi.fn(), redo: vi.fn(), cut: vi.fn(), copy: vi.fn(), paste: vi.fn(), pastePlain: vi.fn(), selectAll: vi.fn(), copyText: vi.fn(), copyImage: vi.fn() });
const labels = (items: ReturnType<typeof pageMenu>) => items.map(item => item.type === 'separator' ? '---' : item.label);
const click = (items: ReturnType<typeof pageMenu>, label: string) => (items.find(item => item.label === label)!.click as () => void)();

describe('menú del botón derecho en las apps', () => {
  it('sin nada que hacer (página sin selección, enlace ni imagen) no hay menú', () => {
    expect(pageMenu(params(), actions())).toEqual([]);
  });

  it('en un campo de texto: deshacer, rehacer, cortar, copiar, pegar y seleccionar todo, según lo que permite la página', () => {
    const items = pageMenu(params({ isEditable: true, editFlags: { ...ALL_EDIT, canUndo: false, canCut: false } }), actions());
    expect(labels(items)).toEqual(['Deshacer', 'Rehacer', '---', 'Cortar', 'Copiar', 'Pegar', '---', 'Seleccionar todo']);
    expect(items.find(item => item.label === 'Deshacer')!.enabled).toBe(false);
    expect(items.find(item => item.label === 'Cortar')!.enabled).toBe(false);
    expect(items.find(item => item.label === 'Pegar')!.enabled).toBe(true);
  });

  it('en un editor con formato ofrece además pegar como texto sin formato', () => {
    const items = pageMenu(params({ isEditable: true, editFlags: { ...ALL_EDIT, canEditRichly: true } }), actions());
    expect(labels(items)).toContain('Pegar como texto sin formato');
  });

  it('una palabra mal escrita muestra las sugerencias primero, y elegir una la reemplaza', () => {
    const act = actions();
    const items = pageMenu(params({ isEditable: true, misspelledWord: 'Werhouse', dictionarySuggestions: ['Warehouse', 'Wherehouse'], editFlags: ALL_EDIT }), act);
    expect(labels(items).slice(0, 4)).toEqual(['Warehouse', 'Wherehouse', 'Agregar al diccionario', '---']);
    click(items, 'Warehouse');
    expect(act.replace).toHaveBeenCalledWith('Warehouse');
    click(items, 'Agregar al diccionario');
    expect(act.learn).toHaveBeenCalledWith('Werhouse');
  });

  it('sin sugerencias lo dice, y como mucho muestra cinco', () => {
    expect(labels(pageMenu(params({ isEditable: true, misspelledWord: 'xqzw', editFlags: ALL_EDIT }), actions())).slice(0, 2)).toEqual(['Sin sugerencias', 'Agregar al diccionario']);
    const many = pageMenu(params({ isEditable: true, misspelledWord: 'aa', dictionarySuggestions: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'], editFlags: ALL_EDIT }), actions());
    expect(labels(many).slice(0, 6)).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'Agregar al diccionario']);
  });

  it('texto seleccionado fuera de un campo: solo copiar', () => {
    const act = actions();
    const items = pageMenu(params({ selectionText: 'hola', editFlags: { ...NO_EDIT, canCopy: true } }), act);
    expect(labels(items)).toEqual(['Copiar']);
    click(items, 'Copiar');
    expect(act.copy).toHaveBeenCalled();
  });

  it('sobre un enlace copia su dirección', () => {
    const act = actions();
    const items = pageMenu(params({ linkURL: 'https://huly.amatime.com/x' }), act);
    expect(labels(items)).toEqual(['Copiar dirección del enlace']);
    click(items, 'Copiar dirección del enlace');
    expect(act.copyText).toHaveBeenCalledWith('https://huly.amatime.com/x');
  });

  it('sobre una imagen copia la imagen y, si es web, su dirección', () => {
    const act = actions();
    const items = pageMenu(params({ mediaType: 'image', hasImageContents: true, srcURL: 'https://x.com/a.png' }), act);
    expect(labels(items)).toEqual(['Copiar imagen', 'Copiar dirección de la imagen']);
    click(items, 'Copiar imagen');
    expect(act.copyImage).toHaveBeenCalled();
    expect(labels(pageMenu(params({ mediaType: 'image', hasImageContents: true, srcURL: 'data:image/png;base64,AAAA' }), actions()))).toEqual(['Copiar imagen']);
  });

  it('un enlace con texto seleccionado junta ambos grupos separados, sin separadores sobrantes', () => {
    const items = pageMenu(params({ linkURL: 'https://a.com/', selectionText: 'a', editFlags: { ...NO_EDIT, canCopy: true } }), actions());
    expect(labels(items)).toEqual(['Copiar dirección del enlace', '---', 'Copiar']);
  });

  it('las acciones de edición llaman a la vista', () => {
    const act = actions();
    const items = pageMenu(params({ isEditable: true, editFlags: { ...ALL_EDIT, canEditRichly: true } }), act);
    for (const [label, fn] of [['Deshacer', act.undo], ['Rehacer', act.redo], ['Cortar', act.cut], ['Pegar', act.paste], ['Pegar como texto sin formato', act.pastePlain], ['Seleccionar todo', act.selectAll]] as const) {
      click(items, label);
      expect(fn, label).toHaveBeenCalled();
    }
  });
});
