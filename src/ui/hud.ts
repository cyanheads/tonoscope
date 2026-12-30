/**
 * @fileoverview The page around the figure: title page, masthead controls, the running figure
 * caption, resonator switch, the strip of note figures, hints, and the about panel. Owns the DOM;
 * knows nothing about audio or the GPU.
 * @module ui/hud
 */

import { keyLabel, type PitchRange } from '../instrument/index.ts';
import { noteAt } from '../music/index.ts';
import type { Vessel } from '../resonance/index.ts';
import { renderFigure } from './figure-glyph.ts';

export type Way = 'play' | 'listen' | 'sing';

export interface HudHandlers {
  readonly onBegin: (withSound: boolean) => void;
  readonly onWay: (way: Way) => void;
  readonly onVessel: (index: number) => void;
  readonly onSound: () => void;
  readonly onCapture: () => void;
  readonly onFigure: (degree: number) => void;
}

export interface CaptionParts {
  readonly figure: number;
  readonly pitch: string;
  readonly text: string;
}

export interface FigureState {
  readonly degree: number;
  readonly amplitude: number;
  readonly hex: string;
}

/** A button in the figure strip and the state last written to it. */
interface FigureButton {
  readonly button: HTMLButtonElement;
  /** The color it glows in while its note sounds; undefined while silent. */
  tone: string | undefined;
  latest: boolean;
}

function required<T extends Element>(root: ParentNode, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element ${selector} in index.html`);
  return element;
}

export class Hud {
  private readonly body = document.body;
  private readonly figures = required<HTMLOListElement>(document, '.figures');
  private readonly caption = required<HTMLParagraphElement>(document, '.caption');
  private readonly figNumber = required<HTMLSpanElement>(document, '.fig-number');
  private readonly figText = required<HTMLSpanElement>(document, '.fig-text');
  private readonly hint = required<HTMLParagraphElement>(document, '.hint');
  private readonly about = required<HTMLElement>(document, '.about');
  private readonly glyphCache = new Map<string, string>();
  private figureButtons = new Map<number, FigureButton>();
  /** The control that opened the about panel, which gets focus back when it closes. */
  private aboutOpener: HTMLElement | undefined;
  /** The button last reached by keyboard, or null once focus lands anywhere by pointer. */
  private tabbedTo: Element | null = null;
  private hintTimer = 0;
  private stripKey = '';
  /** Includes wrapped captions and the device's bottom safe area. */
  footerHeightPx = 0;
  private readonly handlers: HudHandlers;

  constructor(handlers: HudHandlers) {
    this.handlers = handlers;
    const footer = required<HTMLElement>(document, '.plate');
    new ResizeObserver(() => {
      this.footerHeightPx = footer.offsetHeight;
    }).observe(footer, { box: 'border-box' });
    document.addEventListener('click', this.onClick);
    // Read as focus arrives: the first key pressed after a click turns :focus-visible on as well.
    document.addEventListener('focusin', ({ target }) => {
      const tabbed = target instanceof Element && target.matches('button:focus-visible');
      this.tabbedTo = tabbed ? target : null;
    });
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') this.toggleAbout(false);
    });
    // iPhone Safari has no element Fullscreen API, so the button would only throw there.
    const fullscreen = required<HTMLButtonElement>(document, '[data-action="fullscreen"]');
    fullscreen.hidden = !document.fullscreenEnabled;
    document.addEventListener('fullscreenchange', () => {
      fullscreen.setAttribute(
        'aria-label',
        document.fullscreenElement ? 'Leave full screen' : 'Full screen',
      );
    });
  }

  setStarted(): void {
    this.body.classList.add('started');
  }

  get aboutOpen(): boolean {
    return !this.about.hidden;
  }

  /** A button reached by keyboard has focus, so Space belongs to it. */
  get buttonAwaitsSpace(): boolean {
    return this.tabbedTo !== null && this.tabbedTo === document.activeElement;
  }

  /**
   * Open or close the about panel. Opening moves focus to its close button; closing hands focus
   * back to the control that opened it.
   */
  toggleAbout(open: boolean, opener?: HTMLElement): void {
    this.about.hidden = !open;
    if (open) {
      this.aboutOpener = opener;
      required<HTMLButtonElement>(this.about, '.close').focus();
    } else {
      this.aboutOpener?.focus();
      this.aboutOpener = undefined;
    }
  }

  setWay(way: Way): void {
    for (const button of document.querySelectorAll<HTMLButtonElement>('[data-way]')) {
      button.setAttribute('aria-pressed', String(button.dataset.way === way));
    }
    // Listen and Sing change the caption many times a bar; only notes played by hand are announced.
    this.caption.setAttribute('aria-live', way === 'play' ? 'polite' : 'off');
  }

  setVessel(index: number): void {
    for (const button of document.querySelectorAll<HTMLButtonElement>('[data-vessel]')) {
      button.setAttribute('aria-pressed', String(Number(button.dataset.vessel) === index));
    }
  }

  setSound(on: boolean): void {
    const button = required<HTMLButtonElement>(document, '[data-action="sound"]');
    button.setAttribute('aria-pressed', String(on));
  }

  setNoteColor(hex: string): void {
    document.documentElement.style.setProperty('--note', hex);
  }

  setCaption(parts: CaptionParts | null): void {
    if (!parts) {
      this.figNumber.textContent = '';
      this.figText.replaceChildren();
      return;
    }
    this.figNumber.textContent = `Fig. ${parts.figure}.`;
    const pitch = document.createElement('span');
    pitch.className = 'pitch';
    pitch.textContent = parts.pitch;
    this.figText.replaceChildren(pitch, document.createTextNode(`: ${parts.text}.`));
  }

  /** Rebuild the figure strip when the vessel, the playable range or the pixel density changes. */
  showFigures(vessel: Vessel, tables: Float32Array, range: PitchRange): void {
    const size = Math.round(40 * Math.min(2, window.devicePixelRatio || 1));
    const key = `${vessel.index}:${range.low}-${range.high}:${size}`;
    if (key === this.stripKey) return;
    this.stripKey = key;
    this.figureButtons = new Map();
    const items: HTMLLIElement[] = [];
    for (let degree = range.low; degree <= range.high; degree += 1) {
      const mode = vessel.modes[degree];
      if (!mode) continue;
      const cacheKey = `${vessel.index}:${degree}:${size}`;
      let url = this.glyphCache.get(cacheKey);
      if (!url) {
        url = renderFigure(vessel, mode, tables, size);
        this.glyphCache.set(cacheKey, url);
      }
      const li = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'figure';
      button.dataset.degree = String(degree);
      const note = noteAt(degree);
      button.setAttribute('aria-label', `Figure ${degree + 1}, ${note.name}${note.octave}`);
      const glyph = document.createElement('span');
      glyph.className = 'glyph';
      glyph.style.maskImage = `url(${url})`;
      glyph.style.setProperty('-webkit-mask-image', `url(${url})`);
      const label = document.createElement('span');
      label.className = 'key';
      label.textContent = keyLabel(degree);
      button.append(glyph, label);
      li.append(button);
      items.push(li);
      this.figureButtons.set(degree, { button, tone: undefined, latest: false });
    }
    this.figures.replaceChildren(...items);
  }

  /** Light the figures of sounding notes in their colors, writing only to buttons that changed. */
  updateFigures(sounding: readonly FigureState[], latest: number | null): void {
    const lit = new Map(sounding.filter((s) => s.amplitude > 0.06).map((s) => [s.degree, s.hex]));
    for (const [degree, figure] of this.figureButtons) {
      const tone = lit.get(degree);
      if (tone !== figure.tone) {
        // A figure falling silent keeps its --tone, so the color fades out rather than snapping.
        if (tone) figure.button.style.setProperty('--tone', tone);
        figure.button.classList.toggle('sounding', tone !== undefined);
        figure.tone = tone;
      }
      const isLatest = degree === latest;
      if (isLatest !== figure.latest) {
        figure.button.classList.toggle('latest', isLatest);
        figure.latest = isLatest;
      }
    }
  }

  showHint(text: string, seconds: number): void {
    window.clearTimeout(this.hintTimer);
    this.hint.textContent = text;
    this.hint.hidden = false;
    this.hint.classList.remove('fading');
    this.hintTimer = window.setTimeout(() => this.clearHint(), seconds * 1000);
  }

  clearHint(): void {
    if (this.hint.hidden) return;
    this.hint.classList.add('fading');
    window.clearTimeout(this.hintTimer);
    this.hintTimer = window.setTimeout(() => {
      this.hint.hidden = true;
    }, 1000);
  }

  /** Replace the title page with why the figures cannot be drawn, and a reload if it may help. */
  showUnsupported(reason: string, offerReload: boolean): void {
    required<HTMLElement>(document, '.title-page').hidden = true;
    const panel = required<HTMLElement>(document, '.unsupported');
    required<HTMLElement>(panel, '[data-slot="reason"]').textContent = reason;
    required<HTMLElement>(panel, '.begin').hidden = !offerReload;
    panel.hidden = false;
  }

  private readonly onClick = (event: MouseEvent): void => {
    const target = event.target instanceof Element ? event.target : null;
    const control = target?.closest<HTMLElement>(
      '[data-action], [data-way], [data-vessel], [data-degree]',
    );
    if (!control) return;
    const { action, way, vessel, degree } = control.dataset;
    if (action) event.preventDefault();
    switch (action) {
      case 'begin-sound':
        this.handlers.onBegin(true);
        return;
      case 'begin-silent':
        this.handlers.onBegin(false);
        return;
      case 'sound':
        this.handlers.onSound();
        return;
      case 'capture':
        this.handlers.onCapture();
        return;
      case 'fullscreen':
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen();
        return;
      case 'about':
        this.toggleAbout(!this.aboutOpen, control);
        return;
      case 'reload':
        location.reload();
        return;
    }
    if (way === 'play' || way === 'listen' || way === 'sing') this.handlers.onWay(way);
    else if (vessel !== undefined) this.handlers.onVessel(Number(vessel));
    else if (degree !== undefined) this.handlers.onFigure(Number(degree));
  };
}
