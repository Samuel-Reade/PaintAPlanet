import { find } from './find.ts';

export interface ShareActions {
  /** A link to the world on display, or undefined if it is too large for one. */
  link(): string | undefined;
  file(): { readonly name: string; readonly bytes: Uint8Array };
  openFile(file: File): void;
}

/** Copies a link to the world, and offers a file for worlds that outgrow one. */
export class ShareBox {
  private readonly actions: ShareActions;
  private readonly button = find<HTMLButtonElement>('share');
  private readonly box = find('share-box');
  private readonly status = find('share-status');
  private readonly field = find<HTMLInputElement>('share-link');

  constructor(actions: ShareActions) {
    this.actions = actions;
    this.button.addEventListener('click', () => void this.share());
    this.field.addEventListener('focus', () => this.field.select());
    find('save-file').addEventListener('click', () => this.save());
    const picker = find<HTMLInputElement>('file');
    find('open-file').addEventListener('click', () => picker.click());
    picker.addEventListener('change', () => {
      const file = picker.files?.[0];
      // Cleared so that picking the same file again still counts as a change.
      picker.value = '';
      if (file) actions.openFile(file);
    });
  }

  /** The world changed, so a link on display would be out of date. */
  close(): void {
    this.toggle(false);
  }

  private async share(): Promise<void> {
    const link = this.actions.link();
    this.toggle(true);
    this.field.hidden = link === undefined;
    if (link === undefined) {
      this.status.textContent = 'This world has too many edits for a link. Save it as a file instead. Nothing is left out.';
      return;
    }
    this.field.value = link;
    const copied = await this.copy(link);
    this.status.textContent = copied ? 'Link copied. It rebuilds this world.' : 'Copy this link to share the world.';
    if (!copied) this.field.focus();
  }

  private async copy(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false; // Not allowed here, or the page is not on a secure address.
    }
  }

  private save(): void {
    const { name, bytes } = this.actions.file();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
    this.status.textContent = `Saved as ${name}.`;
  }

  private toggle(open: boolean): void {
    this.box.hidden = !open;
    this.button.setAttribute('aria-expanded', String(open));
  }
}
