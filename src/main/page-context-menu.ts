import type { ContextMenuParams, MenuItemConstructorOptions } from 'electron';

/** Lo que el menú necesita del evento `context-menu`: así se prueba sin Electron. */
export type PageMenuParams = Pick<ContextMenuParams, 'isEditable' | 'selectionText' | 'misspelledWord' | 'dictionarySuggestions' | 'linkURL' | 'srcURL' | 'mediaType' | 'hasImageContents' | 'editFlags'>;
/** Acciones sobre la vista donde se hizo clic (no la enfocada de la ventana: con varias vistas no son la misma). */
export interface PageMenuActions {
  replace(word: string): void; learn(word: string): void;
  undo(): void; redo(): void; cut(): void; copy(): void; paste(): void; pastePlain(): void; selectAll(): void;
  copyText(text: string): void; copyImage(): void;
}

const MAX_SUGGESTIONS = 5;
const web = (url: string) => /^https?:\/\//i.test(url);

/** Menú del botón derecho de una página, como el de Chrome en lo esencial: ortografía, enlace, imagen y edición. Vacío si no hay nada que ofrecer. */
export function pageMenu(params: PageMenuParams, act: PageMenuActions): MenuItemConstructorOptions[] {
  const flags = params.editFlags;
  const groups: MenuItemConstructorOptions[][] = [];
  if (params.isEditable && params.misspelledWord) {
    const suggestions = params.dictionarySuggestions.slice(0, MAX_SUGGESTIONS);
    groups.push([
      ...(suggestions.length ? suggestions.map(word => ({ label: word, click: () => act.replace(word) })) : [{ label: 'Sin sugerencias', enabled: false }]),
      { label: 'Agregar al diccionario', click: () => act.learn(params.misspelledWord) },
    ]);
  }
  if (params.linkURL) groups.push([{ label: 'Copiar dirección del enlace', click: () => act.copyText(params.linkURL) }]);
  if (params.mediaType === 'image' && params.hasImageContents) {
    groups.push([
      { label: 'Copiar imagen', click: act.copyImage },
      ...(web(params.srcURL) ? [{ label: 'Copiar dirección de la imagen', click: () => act.copyText(params.srcURL) }] : []),
    ]);
  }
  if (params.isEditable) {
    groups.push(
      [
        { label: 'Deshacer', accelerator: 'CmdOrCtrl+Z', registerAccelerator: false, enabled: flags.canUndo, click: act.undo },
        { label: 'Rehacer', accelerator: 'CmdOrCtrl+Y', registerAccelerator: false, enabled: flags.canRedo, click: act.redo },
      ],
      [
        { label: 'Cortar', accelerator: 'CmdOrCtrl+X', registerAccelerator: false, enabled: flags.canCut, click: act.cut },
        { label: 'Copiar', accelerator: 'CmdOrCtrl+C', registerAccelerator: false, enabled: flags.canCopy, click: act.copy },
        { label: 'Pegar', accelerator: 'CmdOrCtrl+V', registerAccelerator: false, enabled: flags.canPaste, click: act.paste },
        ...(flags.canEditRichly ? [{ label: 'Pegar como texto sin formato', accelerator: 'CmdOrCtrl+Shift+V', registerAccelerator: false, enabled: flags.canPaste, click: act.pastePlain }] : []),
      ],
      [{ label: 'Seleccionar todo', accelerator: 'CmdOrCtrl+A', registerAccelerator: false, enabled: flags.canSelectAll, click: act.selectAll }],
    );
  } else if (params.selectionText.trim()) {
    groups.push([{ label: 'Copiar', accelerator: 'CmdOrCtrl+C', registerAccelerator: false, enabled: flags.canCopy, click: act.copy }]);
  }
  return groups.flatMap((group, index) => index === 0 ? group : [{ type: 'separator' as const }, ...group]);
}
