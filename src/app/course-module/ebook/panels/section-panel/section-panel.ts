import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { EbookStore } from '../../store';
import { ColorField, NumberField, SelectField } from '../../ui/fields';
import { Icon } from '../../ui/icon';
import { RGBA } from '../../models';
import { fromHex } from '../../style-utils';

// Extra section settings edited by this panel
interface SectionExtras {
  scrollEffect: string;
  overlayOn: boolean;
  overlayOpacity: number;
  overlayColor: RGBA;
  bgVideo: string;
  bgEmbed: string;
  bgSvg: string;
  dividerStyle: string;
  dividerHeight: number;
  dividerColor: RGBA;
}

const EXTRA_DEFAULTS: SectionExtras = {
  scrollEffect: 'none',
  overlayOn: false,
  overlayOpacity: 80,
  overlayColor: fromHex('#4841c0'),
  bgVideo: '',
  bgEmbed: '',
  bgSvg: '',
  dividerStyle: 'none',
  dividerHeight: 40,
  dividerColor: fromHex('#4841c0'),
};

@Component({
  selector: 'app-section-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SelectField, NumberField, ColorField, Icon],
  templateUrl: './section-panel.html',
  styleUrl: './section-panel.css',
})
export class SectionPanel {
  protected readonly store = inject(EbookStore);
  protected readonly s = this.store.selectedSection;
  protected readonly colOptions = [1, 2, 3, 4].map((n) => ({ value: n, label: `${n} column${n > 1 ? 's' : ''}` }));
  protected readonly alignOptions = ['left', 'center', 'right'].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) }));
  protected readonly widthOptions = [
    { value: 'full', label: 'Full width' },
    { value: 'boxed', label: 'Boxed' },
  ];
  protected readonly bgOptions = [
    { value: 'color', label: 'Color' },
    { value: 'image', label: 'Image' },
    { value: 'video', label: 'Video' },
    { value: 'embed', label: 'Embed' },
    { value: 'svg', label: 'SVG' },
  ];
  protected readonly scrollOptions = [
    { value: 'none', label: 'None' },
    { value: 'parallax', label: 'Parallax' },
    { value: 'fixed', label: 'Fixed' },
    { value: 'zoom', label: 'Zoom' },
  ];
  protected readonly dividerOptions = [
    { value: 'none', label: 'None' },
    { value: 'line', label: 'Line' },
    { value: 'wave', label: 'Wave' },
    { value: 'slant', label: 'Slant' },
  ];
  protected readonly tab = signal<'background' | 'divider'>('background');
  protected readonly x = computed<SectionExtras>(() => ({ ...EXTRA_DEFAULTS, ...(this.s() as Partial<SectionExtras> | undefined) }));
  protected readonly shadowOptions = ['none', 'soft', 'medium', 'strong'].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) }));
  protected readonly onOff = [
    { value: 'off', label: 'Off' },
    { value: 'on', label: 'On' },
  ];

  protected async pickBg(e: Event) {
    const input = e.target as HTMLInputElement;
    const src = await this.store.readFile(input.files?.[0]);
    if (src) this.store.updateSection({ bgImage: src });
    input.value = '';
  }

  protected setExtra(patch: Partial<SectionExtras>) {
    this.store.updateSection(patch as any);
  }

  protected setPercent(value: unknown) {
    this.setExtra({ overlayOpacity: Math.min(100, Math.max(0, Number(value) || 0)) });
  }

  protected setText(key: 'bgVideo' | 'bgEmbed' | 'bgSvg', e: Event) {
    this.setExtra({ [key]: (e.target as HTMLInputElement | HTMLTextAreaElement).value });
  }
}
