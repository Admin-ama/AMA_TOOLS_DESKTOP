import { Menu, WebContentsView, app, clipboard, session, shell, type BaseWindow, type BrowserWindow } from 'electron';
import { existsSync, mkdirSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { createDownloadOrganizer } from './download-organizer';
import { downloadHistory } from './download-history';
import { DEFAULT_SPLIT_SERVICE, type ApplicationTab, type Service, type AppId, type ServiceState, type Snapshot, type Preferences, type SplitCapture, type FrozenView } from '../shared/contracts';
import { permissionAllowed } from './permissions';
import { allowedNavigation, allowedDownload, popupAllowed, shareableUrl, contentBounds, splitBounds, partitionFor, remotePreferences, catalogOf, groupMembers, windowAction, sessionBridges, assistantPrompt, assistantChatUrl } from './policy';
import { ApplicationTabs } from './application-tabs';
import { mainAppFor } from '../shared/split';
import { isZoomPercent, PAGE_ZOOM } from '../shared/zoom';
import { allowInternalCertificate, ignoresCertificateErrors, originWithoutPort, pushSocketFilter } from './certificate-policy';
import { persistentCookie } from './session-cookies';
import { mirrorChange, syncHost } from './cookie-bridge';
import { pageMenu } from './page-context-menu';

/** `painted`: ya tuvo su primer dom-ready (o falló, o pasó el tope): hasta entonces el DOM muestra "Abriendo…" debajo. */
interface Entry { view: WebContentsView; disposed: boolean; failed: boolean; painted: boolean }
/** Tope para mostrar la vista aunque la página no llegue a dom-ready: nunca queda escondida. */
export const FIRST_PAINT_MAX_MS = 12_000;
/** Lo que cambia entre una pestaña y el panel lateral; el resto (guardas, sesión, descargas, certificados) es común. */
interface Hooks { attach(entry: Entry): void; state(): ServiceState; set(state: ServiceState): void; title(title: string): void; openWindow(url: string, web: Electron.WebContents, target: AppId): void }
const securedSessions = new WeakSet<Electron.Session>();
/** Una sola instancia: las sesiones son comunes a todas las vistas, y las rutas reservadas deben verse entre sí. */
const downloads = createDownloadOrganizer({ downloadsDir: () => app.getPath('downloads'), exists: existsSync });
/** Las sesiones del grupo se comparten entre apps: permisos y descargas se resuelven por vista (webContents), no por sesión. */
const viewServices = new WeakMap<Electron.WebContents, Service>();
/** Sin vista (service worker) rige la app de la sesión: su grupo, o la app misma si la sesión es solo suya. */
const sessionApps = new WeakMap<Electron.Session, Pick<Service, 'id' | 'group'> & Partial<Pick<Service, 'url' | 'custom'>>>();
/** Sesiones en disco ("recordar sesión"): al salir se fuerza el guardado de sus cookies, que Chromium escribe con retraso. */
const storedSessions = new Set<Electron.Session>();
let flushed = false;
app.on('before-quit', event => {
  if (flushed || storedSessions.size === 0) return;
  event.preventDefault();
  flushed = true;
  void Promise.allSettled([...storedSessions].map(stored => stored.cookies.flushStore())).finally(() => app.quit());
});

/** Electron no trae menú del botón derecho: sin esto no hay copiar, pegar ni sugerencias de ortografía en ninguna app. */
export function attachPageMenu(web: Electron.WebContents, window: BaseWindow) {
  web.on('context-menu', (_event, params) => {
    const on = (run: () => void) => () => { if (!web.isDestroyed()) run(); };
    const template = pageMenu(params, {
      replace: word => on(() => web.replaceMisspelling(word))(),
      learn: word => on(() => web.session.addWordToSpellCheckerDictionary(word))(),
      undo: on(() => web.undo()), redo: on(() => web.redo()),
      cut: on(() => web.cut()), copy: on(() => web.copy()), paste: on(() => web.paste()), pastePlain: on(() => web.pasteAndMatchStyle()),
      selectAll: on(() => web.selectAll()),
      copyText: text => clipboard.writeText(text),
      copyImage: on(() => web.copyImageAt(params.x, params.y)),
    });
    if (template.length === 0 || window.isDestroyed()) return;
    // Sin x/y: se abre bajo el puntero (las coordenadas del evento son de la vista, no de la ventana).
    Menu.buildFromTemplate(template).popup({ window, frame: params.frame ?? undefined, sourceType: params.menuSourceType });
  });
}

export class ServiceViewManager {
  private views = new Map<string, Entry>();
  private tabs = new ApplicationTabs();
  get active(): AppId { return this.tabs.active; }
  panel: Snapshot['panel'] = 'service';
  private split: Snapshot['split'] = null;
  private panelEntry?: Entry & { serviceId: AppId };
  /** Última app del área principal antes de la actual: a ella vuelve el área principal si el panel abre sobre AMA IA. No se guarda. */
  private previousApp?: AppId;
  /** Primera dirección del asistente (chat nuevo con el contexto de la página): se usa al crear la vista del panel. */
  private panelUrl?: string;
  /** Mientras se arrastra el divisor las vistas nativas se ocultan: el renderer pinta capturas. */
  private dragging = false;
  /** Sin acceso a la red interna: ninguna vista se muestra ni se crea. Empieza bloqueado hasta la primera sonda. */
  private blocked = true;

  /** Un menú o diálogo del DOM está abierto: las vistas nativas pintan por encima del DOM, así que se ocultan. */
  private overlay = false;

  constructor(private window: BrowserWindow, private readonly globals: Service[], readonly preferences: Preferences, private changed: () => void) {
    window.on('resize', () => this.resize());
  }

  /** Catálogo vigente: globales + páginas del usuario (preferencias). */
  get services(): Service[] { return catalogOf(this.globals, this.preferences.customApps); }

  snapshot(): Omit<Snapshot, 'splash' | 'updates' | 'network' | 'desktopApps' | 'officeApps' | 'downloads'> {
    // Las rutas de las apps de escritorio nunca salen del proceso principal.
    const { desktopApps: _paths, ...preferences } = this.preferences;
    return { services: this.services, active: this.active, activeTabId: this.tabs.activeTabId, zoomPercent: this.preferences.zoom[this.active] ?? PAGE_ZOOM.default, tabs: this.tabs.all, states: this.tabs.serviceStates(this.services.map(service => service.id)), preferences, panel: this.panel, split: this.split ? { ...this.split } : null };
  }

  private update(id: string, state: ServiceState) {
    if (!this.views.has(id)) return;
    this.tabs.update(id, state);
    this.visibility();
    this.changed();
  }

  private shouldShow(id: string) { return !this.splash && !this.blocked && !this.dragging && !this.overlay && id === this.tabs.activeTabId && this.panel === 'service'; }
  private shouldShowPanel() { return !!this.panelEntry && !this.splash && !this.blocked && !this.dragging && !this.overlay && this.panel === 'service' && this.splitLayout() !== null; }

  /** La pantalla de arranque oculta las vistas nativas hasta que el renderer termina su animación de salida. */
  endSplash() {
    if (!this.splash) return;
    this.splash = false;
    this.visibility();
    this.changed();
  }

  private visibility() {
    for (const [id, entry] of this.views) entry.view.setVisible(entry.painted && this.shouldShow(id));
    this.panelEntry?.view.setVisible(this.panelEntry.painted && this.shouldShowPanel());
  }

  private splash = true;
  // Primera carga por servicio: did-start-loading se repite y no sirve para saber si ya hay algo que mostrar.
  private loaded = new Set<AppId>();

  hasLoaded(id: AppId) { return this.loaded.has(id); }

  setBlocked(blocked: boolean) {
    if (this.blocked === blocked) return;
    this.blocked = blocked;
    if (blocked) this.dragging = false;
    if (blocked && this.panel === 'launcher') this.panel = 'service';
    if (!blocked) {
      const current = this.tabs.all.find(tab => tab.id === this.tabs.activeTabId);
      if (current) this.ensureView(current);
      this.ensurePanel();
    }
    this.visibility();
    this.changed();
  }

  resize() {
    const [width, height] = this.window.getContentSize();
    const layout = this.splitLayout();
    for (const { view } of this.views.values()) view.setBounds(layout?.main ?? contentBounds(width, height));
    if (layout) this.panelEntry?.view.setBounds(layout.panel);
    this.panelEntry?.view.setVisible(this.shouldShowPanel());
  }

  private splitLayout() {
    if (!this.split) return null;
    const [width, height] = this.window.getContentSize();
    return splitBounds(width, height, this.split.ratio);
  }

  /** Abre el asistente AMA IA a la derecha con un chat nuevo sobre la página actual; el área principal nunca muestra AMA IA a la vez. */
  openSplit() {
    const opening = !this.split;
    this.panel = 'service';
    this.split = { serviceId: DEFAULT_SPLIT_SERVICE, ratio: this.split?.ratio ?? this.preferences.assistantRatio };
    this.keepPanelAppOut();
    if (opening) this.panelUrl = this.assistantUrl();
    this.ensurePanel();
    this.resize();
    this.visibility();
    this.changed();
  }

  /** Chat nuevo de AMA IA con el texto de contexto de la página que muestra ahora el área principal (sin enviarlo). */
  private assistantUrl(): string {
    const librechat = this.services.find(item => item.id === DEFAULT_SPLIT_SERVICE)!;
    const service = this.services.find(item => item.id === this.tabs.active);
    const web = this.views.get(this.tabs.activeTabId ?? '')?.view.webContents;
    const ready = !!web && !web.isDestroyed() && this.loaded.has(this.tabs.active);
    const prompt = service ? assistantPrompt(service, ready ? web.getTitle() : undefined, ready ? web.getURL() : undefined) : '';
    return assistantChatUrl(librechat.url, prompt);
  }

  /** Reinicia el asistente con el contexto de la página actual; solo con el panel abierto. */
  newAssistantChat() {
    if (!this.split) throw new Error('Panel lateral cerrado');
    const url = this.assistantUrl();
    this.panelUrl = url;
    void this.panelEntry?.view.webContents.loadURL(url).catch(() => undefined);
    this.changed();
  }

  /** Si el área principal muestra la app del panel, pasa a otra (sus pestañas se conservan ocultas). */
  private keepPanelAppOut() {
    if (!this.split || this.tabs.active !== this.split.serviceId) return;
    const target = mainAppFor(this.split.serviceId, this.previousApp, this.preferences.pinned, this.services.map(service => service.id));
    if (target) this.ensureView(this.tabs.switchApplication(target));
  }

  /** La app del panel ya está visible: se enfoca el panel en vez de abrirla también en el área principal. */
  private focusPanel() {
    this.panel = 'service';
    this.panelEntry?.view.webContents.focus();
    this.visibility();
    this.changed();
  }

  /** Recuerda la app que dejó de estar activa (para el área principal cuando el panel abre). */
  private noteActive(before: AppId) {
    if (this.tabs.active !== before) this.previousApp = before;
  }

  /** Devuelve el ratio efectivo (ya limitado a 320 px por lado). */
  setSplitRatio(ratio: number): number {
    if (!this.split) throw new Error('Panel lateral cerrado');
    this.split.ratio = Math.min(0.9, Math.max(0.1, ratio));
    this.split.ratio = this.splitLayout()?.ratio ?? this.split.ratio;
    this.resize();
    this.changed();
    return this.split.ratio;
  }

  setOverlay(active: boolean) {
    if (this.overlay === active) return;
    this.overlay = active;
    this.visibility();
    this.changed();
  }

  /** Cierra las pestañas y el panel de una app (borrado o cambio de origen); si era la activa vuelve a `fallback`. */
  dropApp(id: AppId, fallback: AppId) {
    if (this.split?.serviceId === id) this.closeSplit();
    const wasActive = this.tabs.active === id;
    for (const tab of this.tabs.all) if (tab.serviceId === id) this.destroyView(tab.id);
    this.tabs.removeApp(id);
    delete this.preferences.zoom[id];
    this.loaded.delete(id);
    if (wasActive) this.ensureView(this.tabs.switchApplication(fallback)); // El panel visible no cambia: puede ser el launcher.
    this.keepPanelAppOut();
    this.visibility();
    this.changed();
  }

  /**
   * Sesión compartida (cookie-bridge): la ventana OAuth que abre `target` (p. ej. el MCP de la app en AMA IA) usa la cuenta de la pestaña de `source`.
   * Al arrancar, `target` recibe las cookies del host que tiene la pestaña; después, la pestaña manda en altas y bajas
   * y un login hecho en la ventana OAuth vuelve a la pestaña. Se escuchan ambas particiones (recordar sesión sí/no); solo actúa la vigente.
   */
  shareSessions() {
    const current = (service: Service) => session.fromPartition(partitionFor(service.id, this.preferences.remember[service.id] ?? true, service.group));
    const warn = (error: unknown) => console.warn('[sesión compartida] no se pudo reflejar una cookie:', String(error));
    for (const { source, target } of sessionBridges(this.services)) {
      const host = new URL(source.url).hostname;
      void syncHost(current(source).cookies, current(target).cookies, host).catch(warn);
      for (const persistent of [true, false]) {
        const from = session.fromPartition(partitionFor(source.id, persistent, source.group));
        const to = session.fromPartition(partitionFor(target.id, persistent, target.group));
        from.cookies.on('changed', (_event, cookie, cause, removed) => { if (from === current(source)) void mirrorChange(current(target).cookies, host, cookie, cause, removed, true).catch(warn); });
        to.cookies.on('changed', (_event, cookie, cause, removed) => { if (to === current(target)) void mirrorChange(current(source).cookies, host, cookie, cause, removed, false).catch(warn); });
      }
    }
  }

  /** Borra la sesión guardada (persistente y temporal) de una app sin tocar sus pestañas. */
  async wipeStorage(id: AppId) {
    const group = this.services.find(service => service.id === id)?.group;
    for (const persistent of [true, false]) {
      const isolated = session.fromPartition(partitionFor(id, persistent, group));
      await isolated.closeAllConnections();
      await isolated.clearStorageData();
      await isolated.clearCache();
    }
  }

  setDragging(active: boolean) {
    if (!this.split) throw new Error('Panel lateral cerrado');
    this.dragging = active;
    this.visibility();
    this.changed();
  }

  closeSplit() {
    this.split = null;
    this.panelUrl = undefined;
    this.dragging = false;
    this.destroyPanel();
    this.resize();
    this.visibility();
    this.changed();
  }

  /** Cierra el panel y abre ese servicio, en la misma página, como pestaña del área principal. */
  splitToTab() {
    if (!this.split) throw new Error('Panel lateral cerrado');
    const { serviceId } = this.split;
    const service = this.services.find(item => item.id === serviceId)!;
    const current = this.panelEntry?.view.webContents.getURL();
    this.closeSplit();
    this.openTab(serviceId, current && allowedNavigation(current, service) ? current : undefined);
  }

  /** Lo que se ve ahora (vista activa y panel): el renderer lo muestra congelado mientras un menú DOM obliga a ocultarlas. */
  async freeze(): Promise<FrozenView[]> {
    const shown = [...this.views.values(), this.panelEntry].filter((entry): entry is Entry => !!entry && !entry.disposed && !entry.view.webContents.isDestroyed() && entry.view.getVisible());
    const shots = await Promise.all(shown.map(async entry => {
      try {
        const image = await entry.view.webContents.capturePage();
        return image.isEmpty() ? null : { image: 'data:image/jpeg;base64,' + image.toJPEG(75).toString('base64'), bounds: entry.view.getBounds() };
      } catch { return null; }
    }));
    return shots.filter((shot): shot is FrozenView => !!shot);
  }

  async capture(): Promise<SplitCapture> {
    if (!this.split) throw new Error('Panel lateral cerrado');
    const grab = async (entry?: Entry) => {
      try {
        if (!entry || entry.disposed || entry.view.webContents.isDestroyed()) return null;
        const image = await entry.view.webContents.capturePage();
        return image.isEmpty() ? null : 'data:image/jpeg;base64,' + image.toJPEG(70).toString('base64');
      } catch { return null; }
    };
    return { main: await grab(this.views.get(this.tabs.activeTabId ?? '')), panel: await grab(this.panelEntry) };
  }

  private ensurePanel() {
    if (this.blocked || !this.split || this.panelEntry) return;
    const serviceId = this.split.serviceId;
    const service = this.services.find(item => item.id === serviceId)!;
    this.build(service, {
      attach: entry => { this.panelEntry = Object.assign(entry, { serviceId }); },
      state: () => ({ status: 'ready' }),
      set: () => undefined,
      title: () => undefined,
      // Los enlaces internos que abren ventana navegan dentro del propio panel; los de otra app, en una pestaña de esa app.
      openWindow: (url, web, appId) => {
        if (allowedNavigation(url, service)) void web.loadURL(url).catch(() => undefined);
        else this.openTab(appId, url);
      },
    }, this.panelUrl);
  }

  private destroyPanel() {
    const entry = this.panelEntry;
    if (!entry) return;
    entry.disposed = true;
    this.window.contentView.removeChildView(entry.view);
    if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close();
    this.panelEntry = undefined;
  }

  activate(id: AppId) {
    // AMA IA desde la barra con el asistente abierto: se expande la misma conversación a pantalla completa.
    if (this.split?.serviceId === id) return this.splitToTab();
    const before = this.active;
    this.panel = 'service';
    const tab = this.tabs.switchApplication(id);
    this.noteActive(before);
    this.ensureView(tab);
    this.visibility();
    this.changed();
  }

  openTab(serviceId: AppId = this.active, url?: string, focus = true) {
    const service = this.services.find(item => item.id === serviceId)!;
    if (url && !allowedNavigation(url, service)) throw new Error('Destino de pestaña inválido');
    if (this.split?.serviceId === serviceId) {
      // AMA IA ya está en el panel: el enlace se carga allí y no se abre pestaña en el área principal.
      if (url) void this.panelEntry?.view.webContents.loadURL(url).catch(() => undefined);
      if (focus) this.focusPanel();
      return;
    }
    const before = this.active;
    const tab = this.tabs.open(serviceId, focus);
    this.noteActive(before);
    if (focus) this.panel = 'service';
    this.ensureView(tab, url);
    this.visibility();
    this.changed();
  }

  selectTab(id: string) {
    if (this.split && this.tabs.all.find(item => item.id === id)?.serviceId === this.split.serviceId) return this.focusPanel();
    const before = this.active;
    const tab = this.tabs.select(id);
    this.noteActive(before);
    this.panel = 'service';
    this.ensureView(tab);
    this.visibility();
    this.changed();
  }

  closeTab(id: string) {
    // App no fijada: cerrar su última pestaña la cierra, como en una barra de tareas.
    const fallback = this.preferences.pinned.includes(this.tabs.active) ? undefined : this.preferences.pinned[0];
    const before = this.active;
    this.tabs.close(id, fallback); // Validar antes de destruir una vista.
    this.noteActive(before);
    this.destroyView(id);
    this.keepPanelAppOut();
    this.ensureView(this.tabs.current);
    this.visibility();
    this.changed();
  }

  /** URL que muestra la pestaña, para copiarla o abrirla en el navegador; sin cargar aún, la de su app. */
  tabUrl(id: string): string {
    const tab = this.tabs.all.find(item => item.id === id);
    const service = tab && this.services.find(item => item.id === tab.serviceId);
    if (!tab || !service) throw new Error('Pestaña inválida');
    return shareableUrl(this.views.get(id)?.view.webContents.getURL(), service);
  }

  private ensureView(tab: ApplicationTab, url?: string) {
    if (!this.blocked && !this.views.has(tab.id)) this.create(tab, url);
  }

  showPanel(panel: Snapshot['panel']) {
    this.panel = panel;
    this.visibility();
    this.changed();
  }

  reload() {
    const entry = this.views.get(this.tabs.activeTabId ?? '');
    if (entry) entry.view.webContents.reload();
    else this.activate(this.active);
  }

  zoom(percent: number) {
    if (!isZoomPercent(percent)) throw new Error('Zoom inválido');
    if (percent === PAGE_ZOOM.default) delete this.preferences.zoom[this.active];
    else this.preferences.zoom[this.active] = percent;
    for (const tab of this.tabs.all) {
      if (tab.serviceId === this.active) this.views.get(tab.id)?.view.webContents.setZoomFactor(percent / 100);
    }
    if (this.panelEntry?.serviceId === this.active) this.panelEntry.view.webContents.setZoomFactor(percent / 100);
    this.changed();
  }

  private create(tab: ApplicationTab, url?: string) {
    const service = this.services.find(item => item.id === tab.serviceId)!;
    const id = tab.id;
    this.build(service, {
      attach: entry => { this.views.set(id, entry); entry.view.setVisible(this.shouldShow(id)); },
      state: () => this.tabs.all.find(item => item.id === id)!.state,
      set: state => this.update(id, state),
      title: title => { this.tabs.updateTitle(id, title); this.changed(); },
      // Grupo Microsoft: el enlace se abre como pestaña de la app a la que pertenece (p. ej. un documento de SharePoint desde Outlook).
      openWindow: (target, _web, appId) => this.openTab(appId, target, service.id === this.active && this.panel === 'service'),
    }, url);
  }

  /** Vista remota de un servicio con todas las guardas (navegación, ventanas, descargas, certificados, permisos). */
  private build(service: Service, hooks: Hooks, url?: string) {
    const view = new WebContentsView({ webPreferences: remotePreferences(service.id, this.preferences.remember[service.id] ?? true, service.group) });
    const entry: Entry = { view, disposed: false, failed: false, painted: false };
    // Sin esto la vista vacía (fondo oscuro) tapa el indicador de carga del DOM hasta que llega el sitio.
    const reveal = () => { if (entry.painted || entry.disposed) return; entry.painted = true; clearTimeout(revealTimer); this.visibility(); };
    const revealTimer = setTimeout(reveal, FIRST_PAINT_MAX_MS);
    hooks.attach(entry);
    view.setBackgroundColor('#020617');
    this.window.contentView.addChildView(view);
    this.resize();
    const web = view.webContents;
    web.on('certificate-error', (event, destination, error, _certificate, callback) => {
      if (!entry.disposed && allowInternalCertificate(destination, error)) {
        event.preventDefault();
        callback(true);
      } else callback(false);
    });
    viewServices.set(web, service);
    attachPageMenu(web, this.window);
    // WORKAROUND n8n (ver certificate-policy.ts): el push wss:// no pasa por certificate-error ni el nginx acepta el Origin con puerto.
    if (service.id === 'n8n' && ignoresCertificateErrors(service.url)) {
      try {
        web.debugger.attach('1.3');
        void web.debugger.sendCommand('Security.setIgnoreCertificateErrors', { ignore: true }).catch(error => console.warn('[n8n] no se pudo relajar el certificado:', String(error)));
      } catch (error) { console.warn('[n8n] no se pudo adjuntar el depurador:', String(error)); }
      web.session.webRequest.onBeforeSendHeaders({ urls: [pushSocketFilter(service.url)] }, (details, callback) => {
        const headers = { ...details.requestHeaders };
        if (headers.Origin) headers.Origin = originWithoutPort(headers.Origin);
        callback({ requestHeaders: headers });
      });
    }
    if (!securedSessions.has(web.session)) {
      // Lo que permissions.ts concede (lo de Chrome) y solo desde el origen de la app o los del grupo; el resto, denegado.
      // Sin vista asociada (service worker, ventana emergente) rige la app de la sesión, sin micrófono ni cámara.
      // Se guarda la sesión, no `web`: esta vista puede cerrarse y la sesión sigue en uso (leer web.session entonces lanza "Object has been destroyed").
      const session = web.session;
      const serviceOf = (wc: Electron.WebContents | null) => (wc ? viewServices.get(wc) : undefined) ?? sessionApps.get(session);
      web.session.setPermissionRequestHandler((wc, permission, callback, details) => callback(permissionAllowed(serviceOf(wc), permission, details.requestingUrl, 'mediaTypes' in details ? details.mediaTypes : undefined)));
      web.session.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => permissionAllowed(serviceOf(wc), permission, requestingOrigin, details.mediaType ? [details.mediaType] : undefined));
      web.session.setDisplayMediaRequestHandler((_request, callback) => callback({})); // Compartir pantalla: no implementado.
      // Solo se baja del origen de la app (o de destinos del grupo Microsoft). Se guarda sin preguntar en Descargas/AMA Tools/<app>/<tipo>.
      web.session.on('will-download', (event, item, wc) => {
        const owner = wc ? viewServices.get(wc) : undefined;
        if (!owner || !allowedDownload(item.getURL(), owner)) { event.preventDefault(); return; }
        let target: string;
        try {
          target = downloads.resolve(owner.name, item.getFilename(), item.getMimeType());
          mkdirSync(dirname(target), { recursive: true });
        } catch (error) {
          console.warn(`[${owner.id}] no se pudo ordenar la descarga; se pregunta dónde guardar:`, String(error));
          return; // Sin savePath, Electron muestra el diálogo "Guardar como".
        }
        item.setSavePath(target);
        const entry = downloadHistory.add({ path: target, name: basename(target), app: owner.name });
        item.once('done', (_event, state) => {
          downloads.release(target);
          if (state === 'completed') downloadHistory.finish(entry, item.getReceivedBytes() || item.getTotalBytes());
          else downloadHistory.fail(entry);
        });
      });
      if (web.session.isPersistent()) {
        // Las cookies de sesión (p. ej. el login de Buk) se borran al cerrar: se guardan con caducidad, como hace Chrome al restaurar la sesión.
        const jar = web.session.cookies;
        jar.on('changed', (_event, cookie, _cause, removed) => {
          const details = removed ? null : persistentCookie(cookie, Date.now() / 1000);
          if (details) void jar.set(details).catch(error => console.warn('No se pudo conservar una cookie de sesión:', cookie.name, String(error)));
        });
        storedSessions.add(web.session);
      }
      sessionApps.set(web.session, service.group ? { id: '', group: service.group } : { id: '', url: service.url, custom: service.custom });
      securedSessions.add(web.session);
    }
    const guard = (event: Electron.Event, target: string) => {
      if (entry.disposed) return;
      if (!allowedNavigation(target, service)) {
        event.preventDefault();
        // Solo el origen: ruta y query pueden llevar códigos o tokens de login.
        let origin = 'URL inválida';
        try { origin = new URL(target).origin; } catch { /* se registra como inválida */ }
        console.warn(`[${service.id}] navegación bloqueada hacia ${origin}`);
        hooks.set({ ...hooks.state(), message: 'Navegación externa bloqueada. Consulta Ayuda.' });
      }
    };
    web.on('will-navigate', guard);
    web.on('will-redirect', guard);
    web.setWindowOpenHandler(details => {
      if (entry.disposed) return { action: 'deny' };
      const action = windowAction(details.url, service, this.services);
      // Login OAuth en ventana emergente (Connect de n8n, MSAL loginPopup, MCP de LibreChat): ventana real con opener para avisar al terminar.
      if (action.kind === 'popup') return { action: 'allow', overrideBrowserWindowOptions: { parent: this.window, autoHideMenuBar: true, backgroundColor: '#ffffff', minimizable: false, title: service.name } };
      // Enlaces "Descargar" a PDF (target=_blank): bajar el archivo en vez de abrir una pestaña vacía.
      if (action.kind === 'download') web.downloadURL(details.url);
      // Enlaces de esta app, de su grupo o de otra app del catálogo (p. ej. un dashboard de Superset o un documento de SharePoint citado por AMA IA): pestaña de esa app.
      else if (action.kind === 'tab') hooks.openWindow(details.url, web, action.app);
      // Cualquier otro sitio https, en el navegador del usuario.
      else if (action.kind === 'browser') void shell.openExternal(details.url).catch(error => console.warn(`[${service.id}] no se pudo abrir el enlace en el navegador:`, String(error)));
      else {
        let origin = 'URL inválida';
        try { origin = new URL(details.url).origin; } catch { /* se registra como inválida */ }
        console.warn(`[${service.id}] ventana bloqueada hacia ${origin}`);
        hooks.set({ ...hooks.state(), message: 'Ventana externa bloqueada. Consulta Ayuda.' });
      }
      return { action: 'deny' };
    });
    // La ventana de login: la app, https o la red interna (el proveedor redirige por varios sitios); sin más ventanas.
    web.on('did-create-window', child => {
      const popup = child.webContents;
      child.setMenu(null);
      attachPageMenu(popup, child);
      const popupGuard = (event: Electron.Event, target: string) => { if (!allowedNavigation(target, service) && !popupAllowed(target)) event.preventDefault(); };
      popup.on('will-navigate', popupGuard);
      popup.on('will-redirect', popupGuard);
      popup.setWindowOpenHandler(() => ({ action: 'deny' }));
      popup.on('certificate-error', (event, destination, error, _certificate, callback) => {
        if (allowInternalCertificate(destination, error)) { event.preventDefault(); callback(true); } else callback(false);
      });
    });
    web.on('did-start-loading', () => {
      if (entry.disposed) return;
      hooks.set({ status: 'loading' });
    });
    web.on('did-start-navigation', (_event, target, _inPlace, mainFrame) => {
      if (mainFrame && allowedNavigation(target, service)) entry.failed = false;
    });
    const updateTitle = (title: string) => { if (!entry.disposed) hooks.title(title); };
    web.on('page-title-updated', (_event, title) => updateTitle(title));
    // Metadatos internos; la página permanece visible desde el inicio.
    web.on('dom-ready', () => {
      if (!entry.disposed) web.setZoomFactor((this.preferences.zoom[service.id] ?? PAGE_ZOOM.default) / 100);
      if (!entry.disposed) updateTitle(web.getTitle());
      if (!entry.disposed && !entry.failed) { this.loaded.add(service.id); hooks.set({ status: 'ready' }); }
      reveal();
    });
    web.on('did-fail-load', (_event, code, _description, _url, mainFrame) => {
      if (!mainFrame || code === -3 || entry.disposed) return;
      entry.failed = true;
      this.loaded.add(service.id);
      hooks.set({ status: 'error', message: `No se pudo cargar el servicio (${code}). Revisa la red o VPN y vuelve a intentar.` });
      reveal();
    });
    web.on('render-process-gone', () => {
      hooks.set({ status: 'error', message: 'La vista del servicio se cerró inesperadamente. Vuelve a intentar.' });
      reveal();
    });
    hooks.set({ status: 'loading' });
    void web.loadURL(url ?? service.url).catch(() => undefined); // Sin tocar el login del servicio.
  }

  private destroyView(id: string) {
    const entry = this.views.get(id);
    if (!entry) return;
    entry.disposed = true;
    this.window.contentView.removeChildView(entry.view);
    if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close();
    this.views.delete(id);
  }

  /** Borra la sesión de una app; si comparte sesión (grupo Microsoft) se cierran las vistas de todo el grupo. */
  async clearSession(id: AppId) {
    const ids = groupMembers(id, this.services).map(service => service.id);
    if (!ids.includes(id)) ids.push(id);
    if (this.split && ids.includes(this.split.serviceId)) this.closeSplit();
    for (const tab of this.tabs.all) if (ids.includes(tab.serviceId)) this.destroyView(tab.id);
    await this.wipeStorage(id);
    for (const member of ids) this.tabs.reset(member);
    this.changed();
    // No recrear mientras Ajustes está abierto; evita que una página escriba otra sesión inmediatamente.
  }

  dispose() {
    this.destroyPanel();
    for (const id of this.views.keys()) this.destroyView(id);
  }
}
