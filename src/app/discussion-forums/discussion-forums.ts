import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, HostListener, inject, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { Attachment, Audience, Discussion, DiscussionMessage, DiscussionService } from '../services/discussion.service';

@Component({
  selector: 'app-discussion-forums',
  imports: [FormsModule, DatePipe],
  templateUrl: './discussion-forums.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DiscussionForums {
  private readonly api = inject(DiscussionService);
  private readonly destroyRef = inject(DestroyRef);
  readonly closed = output<void>();
  /** The single error popup; one signal means messages never stack. */
  readonly problem = signal<{ title: string; message: string; retry?: () => void } | null>(null);
  readonly online = signal(navigator.onLine);
  /** Set while the discard popup is open: the action to run if the user discards. */
  readonly leave = signal<(() => void) | null>(null);

  readonly view = signal<'list' | 'form' | 'thread'>('list');
  readonly items = signal<Discussion[]>([]);
  readonly messages = signal<DiscussionMessage[]>([]);
  readonly canManage = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly notice = signal('');
  readonly groups: { value: Audience; label: string }[] = [
    { value: 'LEARNER', label: 'Learners' },
    { value: 'INSTRUCTOR', label: 'Instructors' },
    { value: 'ADMIN', label: 'Admins' },
  ];

  readonly attachments = signal<Attachment[]>([]);
  readonly file = signal<File | null>(null);
  readonly unmuted = signal<number[]>([]);
  readonly updating = signal<number | null>(null);

  search = '';
  subject = '';
  description = '';
  draft = '';
  audiences = new Set<Audience>();
  current?: Discussion;
  private original = '';

  constructor() {
    this.load();
  }

  filtered(): Discussion[] {
    const term = this.search.trim().toLowerCase();
    return this.items().filter((d) => d.subject.toLowerCase().includes(term));
  }

  labels(d: Discussion): string {
    return this.groups.filter((g) => d.audiences.includes(g.value)).map((g) => g.label).join(', ');
  }

  load(): void {
    this.busy.set(true);
    this.error.set('');
    this.api.unmuted().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({ next: (ids) => this.unmuted.set(ids), error: () => this.unmuted.set([]) });
    this.api.list().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (r) => {
        this.items.set(r.items);
        this.canManage.set(r.canManage);
        this.busy.set(false);
      },
      error: (e) => this.report(e, () => this.load()),
    });
  }

  edit(d?: Discussion): void {
    if (!d) {
      this.openForm();
      return;
    }
    if (this.busy()) return;
    this.busy.set(true);
    this.problem.set(null);
    // Re-read before editing, so a lost connection or deleted topic is reported up front.
    this.api.list().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (r) => {
        this.busy.set(false);
        this.items.set(r.items);
        if (this.view() !== 'list') return;
        const fresh = r.items.find((i) => i.id === d.id);
        if (fresh) this.openForm(fresh);
        else this.problem.set({ title: 'Unable to edit', message: 'This discussion is no longer available.' });
      },
      error: (e) => this.report(e, () => this.edit(d), 'Unable to open the discussion for editing.'),
    });
  }

  private openForm(d?: Discussion): void {
    this.current = d;
    this.subject = d?.subject ?? '';
    this.description = d?.description ?? '';
    this.audiences = new Set(d?.audiences ?? []);
    this.original = this.snapshot();
    this.show('form');
  }

  toggle(a: Audience): void {
    if (!this.audiences.delete(a)) this.audiences.add(a);
  }

  valid(): boolean {
    const s = this.subject.trim().length;
    const d = this.description.trim().length;
    return s >= 3 && s <= 100 && d >= 10 && d <= 2000 && this.audiences.size > 0;
  }

  save(): void {
    if (!this.valid() || this.busy()) return;
    this.busy.set(true);
    const body = { subject: this.subject, description: this.description, audiences: [...this.audiences] };
    this.api.save(body, this.current?.id).subscribe({
      next: (r) => this.done(r.message),
      error: (e) => this.report(e, () => this.save(), 'Unable to save the discussion. Please try again.'),
    });
  }

  remove(d: Discussion): void {
    if (this.busy() || !confirm(`Permanently delete "${d.subject}"?`)) return;
    this.delete(d);
  }

  private delete(d: Discussion): void {
    this.current = d;
    this.busy.set(true);
    this.api.remove(d.id).subscribe({
      next: (r) => this.done(r.message),
      error: (e) => this.report(e, () => this.delete(d), 'Unable to delete the discussion. Please try again.'),
    });
  }

  open(d: Discussion): void {
    this.current = d;
    this.draft = '';
    this.messages.set([]);
    this.file.set(null);
    this.attachments.set([]);
    this.show('thread');
    this.loadThread(d.id);
  }

  private loadThread(id: number): void {
    const retry = () => this.loadThread(id);
    this.api.attachments(id).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (a) => { if (this.current?.id === id) this.attachments.set(a); },
      error: (e) => this.report(e, retry),
    });
    this.api.messages(id).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (m) => { if (this.current?.id === id) this.messages.set(m); },
      error: (e) => this.report(e, retry),
    });
  }

  send(): void {
    const id = this.current?.id;
    const text = this.draft.trim();
    const file = this.file();
    if (!id || (!text && !file) || this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    if (!file) {
      this.sendText(id, text);
      return;
    }
    this.api.upload(id, file).subscribe({
      next: (a) => {
        this.attachments.update((list) => [...list, a]);
        this.file.set(null);
        this.sendText(id, text);
      },
      error: (e: HttpErrorResponse) => {
        const message = e.status === 413 ? 'File exceeds the 5 MB limit'
          : e.status === 400 && e.error?.message ? e.error.message
          : 'File upload failed. Please try again';
        this.report(e, () => this.send(), message, message);
      },
    });
  }

  private sendText(id: number, text: string): void {
    if (!text) {
      this.busy.set(false);
      return;
    }
    this.api.send(id, text).subscribe({
      next: (m) => {
        this.messages.update((list) => [...list, m]);
        this.draft = '';
        this.busy.set(false);
      },
      error: (e) => this.report(e, () => this.send(), 'Message could not be sent. Please try again.'),
    });
  }

  pickFile(input: HTMLInputElement): void {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.file.set(null);
    this.error.set('');
    if (!/\.(jpe?g|png)$/i.test(file.name) || !['image/jpeg', 'image/png'].includes(file.type)) {
      this.error.set('This file type is not supported');
    } else if (file.size > 5 * 1024 * 1024) {
      this.error.set('File exceeds the 5 MB limit');
    } else {
      this.file.set(file);
    }
  }

  download(a: Attachment): void {
    if (!this.current) return;
    this.api.download(this.current.id, a.id).subscribe({
      next: (blob) => {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = a.fileName;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      },
      error: (e) => this.report(e, () => this.download(a), 'Unable to download the file. Please try again.'),
    });
  }

  toggleMute(d: Discussion): void {
    if (this.updating() !== null) return;
    const muted = this.unmuted().includes(d.id);
    this.updating.set(d.id);
    this.error.set('');
    this.api.setMuted(d.id, muted).subscribe({
      next: () => {
        this.unmuted.update((ids) => (muted ? ids.filter((i) => i !== d.id) : [...ids, d.id]));
        this.updating.set(null);
      },
      error: (e) => {
        this.updating.set(null);
        this.report(e, () => this.toggleMute(d), 'Unable to update. Please try again', 'Unable to update. Please try again');
      },
    });
  }

  back(): void {
    this.guard(() => {
      this.show('list');
      this.load();
    });
  }

  close(): void {
    this.guard(() => this.closed.emit());
  }

  @HostListener('document:keydown.escape')
  keepEditing(): void {
    this.leave.set(null);
  }

  discard(): void {
    const action = this.leave();
    this.leave.set(null);
    this.problem.set(null);
    action?.();
  }

  private guard(action: () => void): void {
    // Wait for an in-progress save, so its result is not lost.
    if (this.view() === 'form' && this.busy()) return;
    if (this.dirty()) this.leave.set(action);
    else action();
  }

  @HostListener('window:beforeunload', ['$event'])
  warnUnsaved(event: BeforeUnloadEvent): void {
    if (this.dirty()) event.preventDefault();
  }

  private dirty(): boolean {
    return this.view() === 'form' && this.snapshot() !== this.original;
  }

  private snapshot(): string {
    return JSON.stringify([this.subject, this.description, [...this.audiences].sort()]);
  }

  private show(view: 'list' | 'form' | 'thread'): void {
    this.error.set('');
    this.notice.set('');
    this.view.set(view);
  }

  private done(message: string): void {
    this.busy.set(false);
    this.show('list');
    this.notice.set(message);
    this.load();
  }

  retry(): void {
    const action = this.problem()?.retry;
    if (!action || !this.online()) return;
    this.problem.set(null);
    action();
  }

  @HostListener('window:offline')
  onOffline(): void {
    this.online.set(false);
    this.problem.update((p) => ({
      title: 'Connection lost',
      message: 'Network connection lost. Please check your internet connection and try again.',
      retry: p?.retry,
    }));
  }

  @HostListener('window:online')
  onOnline(): void {
    this.online.set(true);
    const p = this.problem();
    if (p?.title !== 'Connection lost') return;
    this.problem.set(p.retry ? { ...p, title: 'Connection restored', message: 'You are back online. Select Retry to try again.' } : null);
  }

  private report(
    e: HttpErrorResponse,
    retry: () => void,
    fallback = 'Something went wrong. Please try again.',
    fixed?: string,
  ): void {
    this.busy.set(false);
    // Status 0: the browser got no response (offline or backend unreachable).
    if (e.status === 0 || [502, 503, 504].includes(e.status)) {
      this.problem.set({
        title: 'Connection lost',
        message: 'Network connection lost. Please check your internet connection and try again.',
        retry,
      });
      return;
    }
    const client = e.status >= 400 && e.status < 500;
    this.problem.set({
      title: 'Something went wrong',
      message: fixed ?? ((client && e.error?.message) || fallback),
      retry: client ? undefined : retry,
    });
    if (e.status === 404) {
      this.view.set('list');
      this.items.update((list) => list.filter((d) => d.id !== this.current?.id));
    }
  }
}