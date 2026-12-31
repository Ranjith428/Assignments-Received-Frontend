import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, HostListener, OnInit, computed, inject, input, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Observable } from 'rxjs';
import { AssignmentService, AssignmentSummary, AssignmentView } from '../../services/assignment.service';

@Component({
  selector: 'app-assignment',
  imports: [DatePipe, RouterLink],
  templateUrl: './assignment.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AssignmentPage implements OnInit {
  /** True when shown as a tab inside the Course Content view (no breadcrumb or page heading). */
  readonly embedded = input(false);
  /** Assignment to open; the course's first one when not given. */
  readonly assignmentId = input<number | null>(null);

  private readonly api = inject(AssignmentService);
  readonly courseId = Number(inject(ActivatedRoute).snapshot.paramMap.get('courseId'));

  readonly list = signal<AssignmentSummary[]>([]);
  readonly view = signal<AssignmentView | null>(null);
  readonly answers = signal<Record<number, string>>({});
  readonly index = signal(0);
  readonly seconds = signal(0);
  /** Questions the learner has moved away from (an empty one then shows as Incomplete). */
  private readonly left = signal<ReadonlySet<number>>(new Set());
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly message = signal('');

  readonly submission = computed(() => this.view()?.submission ?? null);
  readonly attempting = computed(() => this.submission()?.status === 'IN_PROGRESS');
  readonly tooLong = computed(() => Object.values(this.answers()).some((a) => a.length > 5000));
  readonly canSubmit = computed(() =>
    !!this.view()?.open && !this.busy() && !this.tooLong() &&
    (Object.values(this.answers()).some((a) => a.trim()) || Object.keys(this.submission()?.files ?? {}).length > 0));
  readonly canRetake = computed(() => {
    const v = this.view();
    return !!v?.open && !!v.submission && v.submission.attemptNo < v.maxAttempts;
  });

  constructor() {
    let ticks = 0;
    const timer = setInterval(() => {
      if (this.attempting()) this.seconds.update((s) => s + 1);
      // pick up the instructor's review while the result screen is open
      else if (this.submission()?.status === 'SUBMITTED' && ++ticks % 30 === 0 && !this.busy()) this.select(this.view()!.id);
    }, 1000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  // inputs are only available from here on
  ngOnInit() { this.load(); }

  load() {
    this.loading.set(true);
    this.error.set('');
    this.api.list(this.courseId).subscribe({
      next: (list) => {
        this.list.set(list);
        this.loading.set(false);
        const id = this.assignmentId() ?? list[0]?.id;
        if (id) this.select(id);
      },
      error: (e) => this.fail(e),
    });
  }

  select(id: number) { this.run(this.api.view(id)); }
  start() { this.index.set(0); this.left.set(new Set()); this.run(this.api.action(this.view()!.id, 'start')); }

  submit() {
    if (!this.canSubmit()) return;
    this.run(this.api.action(this.view()!.id, 'submit', { answers: this.answers() }), 'Assignment submitted successfully.');
  }

  cancel() {
    if (!window.confirm('Cancel this attempt? Your answers will be lost.')) return;
    this.run(this.api.action(this.view()!.id, 'cancel'), 'Attempt cancelled.');
  }

  type(value: string) { this.answers.update((a) => ({ ...a, [this.index()]: value })); }

  pick(files: FileList | null) {
    const file = files?.[0];
    if (!file || this.busy()) return;
    if (!/\.(pdf|docx?)$/i.test(file.name)) return this.error.set('This file type is not supported. Upload a PDF, DOC or DOCX file.');
    if (file.size > 10 * 1024 * 1024) return this.error.set('The selected file exceeds the 10 MB limit. Please upload a smaller file.');
    this.run(this.api.upload(this.view()!.id, this.index(), file));
  }

  drop(event: DragEvent) { event.preventDefault(); this.pick(event.dataTransfer?.files ?? null); }
  removeFile() { this.run(this.api.removeFile(this.view()!.id, this.index())); }

  goTo(i: number) {
    this.left.update((seen) => new Set(seen).add(this.index()));
    this.index.set(i);
  }

  /** Completed = stored on the server; Not Saved = typed here but not sent yet. */
  statusText(i: number): 'completed' | 'not saved' | 'incomplete' {
    const typed = this.answers()[i]?.trim() ?? '';
    const saved = this.submission()?.answers?.[i]?.trim() ?? '';
    if (typed !== saved) return 'not saved';
    return saved || this.submission()?.files?.[i] ? 'completed' : 'incomplete';
  }

  paletteClass(i: number) {
    const status = this.statusText(i);
    if (status === 'completed') return 'bg-[#65bacc] text-white';
    if (status === 'not saved') return 'bg-[#ffcc55] text-white';
    if (i === this.index()) return 'bg-[#65bacc] text-white';
    return this.left().has(i) ? 'bg-[#ff5555] text-white' : 'bg-white text-neutral-500';
  }

  clock(total: number) {
    return [total / 3600, (total % 3600) / 60, total % 60].map((n) => String(Math.floor(n)).padStart(2, '0')).join(':');
  }

  canLeave() {
    return !this.attempting() || window.confirm('Your unsubmitted answer will be lost. Leave this page?');
  }

  @HostListener('window:beforeunload', ['$event'])
  warn(event: BeforeUnloadEvent) { if (this.attempting()) event.preventDefault(); }

  private run(request: Observable<AssignmentView>, success = '') {
    this.busy.set(true);
    this.error.set('');
    this.message.set('');
    request.subscribe({
      next: (v) => {
        const sameAttempt = this.view()?.id === v.id && this.submission()?.attemptNo === v.submission?.attemptNo && this.attempting();
        this.view.set(v);
        // keep what is typed on screen while files are uploaded or removed
        if (!sameAttempt) {
          this.answers.set({ ...(v.submission?.answers ?? {}) });
          this.seconds.set(v.submission?.timeSpentSeconds ?? 0);
        }
        this.busy.set(false);
        this.message.set(success);
      },
      error: (e) => this.fail(e),
    });
  }

  private fail(e: HttpErrorResponse) {
    this.loading.set(false);
    this.busy.set(false);
    this.error.set(e.status === 0 ? 'Network problem. Your answer is still here; please try again.'
      : e.error?.message || 'Something went wrong. Please try again.');
    // submitted elsewhere, or the response was lost: show what the server has
    if (e.status === 409 && this.view()) {
      const message = this.error();
      this.api.view(this.view()!.id).subscribe((v) => { this.view.set(v); this.error.set(message); });
    }
  }
}