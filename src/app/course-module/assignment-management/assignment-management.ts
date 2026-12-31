import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, HostListener, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Observable } from 'rxjs';
import {
  AssignmentDetail, AssignmentFile, AssignmentSave, AssignmentService, AssignmentSubmission,
} from '../../services/assignment.service';
import { AuthService } from '../../services/auth';
import { TokenStorageService } from '../../services/token-storage.service';
import { readReturn, writeReturn } from './assignment-return';

type Side = 'question' | 'answer';
interface Question {
  key: number; text: string; modelAnswer: string;
  questionFile: AssignmentFile | null; answerFile: AssignmentFile | null;
  questionError: string; answerError: string; uploading: Side[];
}
interface Form {
  id: number | null; title: string; revision: number | null; requestKey: string; attemptCount: number;
  textReply: boolean; fileReply: boolean; points: string; dueDate: string; originalDueAt: string | null;
  questions: Question[];
}
interface Review { score: string; passed: boolean; feedback: string; error: string; busy: boolean; }

let nextKey = 1;
const blank = (): Question => ({
  key: nextKey++, text: '', modelAnswer: '', questionFile: null, answerFile: null,
  questionError: '', answerError: '', uploading: [],
});
const newForm = (): Form => ({
  id: null, title: '', revision: null, requestKey: `${Date.now()}-${Math.random().toString(36).slice(2)}`, attemptCount: 0,
  textReply: false, fileReply: false, points: '', dueDate: '', originalDueAt: null, questions: [blank()],
});
/** yyyy-MM-dd in the user's own time zone. */
const localDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

@Component({
  selector: 'app-assignment-management',
  imports: [DatePipe, NgTemplateOutlet],
  templateUrl: './assignment-management.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AssignmentManagement {
  private readonly api = inject(AssignmentService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly tokens = inject(TokenStorageService);
  private readonly userId = inject(AuthService).user()?.id ?? 0;
  readonly courseId = Number(this.route.snapshot.paramMap.get('courseId'));
  private readonly sectionId = Number(this.route.snapshot.queryParamMap.get('sectionId')) || null;
  private readonly pageUrl = this.router.url;
  readonly today = localDate(new Date());

  readonly form = signal<Form>(newForm());
  readonly dirty = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly success = signal('');
  readonly submitted = signal(false);
  readonly preview = signal(false);
  readonly tab = signal<'build' | 'review'>('build');
  readonly submissions = signal<AssignmentSubmission[] | null>(null);
  readonly reviews = signal<Record<number, Review>>({});
  readonly confirm = signal<{ title: string; message: string; action: string; done: (ok: boolean) => void } | null>(null);

  /** Questions, reply method and points cannot change once a learner has started. */
  readonly locked = computed(() => this.form().attemptCount > 0);
  readonly uploading = computed(() => this.form().questions.some((q) => q.uploading.length > 0));
  readonly canPreview = computed(() => this.form().questions.some((q) => q.text.trim() || q.questionFile));
  readonly canSave = computed(() => this.dirty() && !this.busy() && !this.uploading());
  readonly replyError = computed(() =>
    this.submitted() && !this.form().textReply && !this.form().fileReply
      ? 'Select at least one reply method (Text Assignment or Upload Assignment).' : '');
  readonly pointsError = computed(() => {
    const p = this.form().points.trim();
    return p && !(/^\d+$/.test(p) && +p >= 1 && +p <= 100) ? 'Points must be a whole number between 1 and 100.' : '';
  });
  readonly dueError = computed(() => {
    const f = this.form();
    const changed = f.dueDate !== (f.originalDueAt ? localDate(new Date(f.originalDueAt)) : '');
    return f.dueDate && changed && f.dueDate < this.today ? 'Due date cannot be in the past.' : '';
  });
  readonly dueLabel = computed(() => this.form().dueDate.split('-').reverse().join('/'));

  constructor() {
    const saved = readReturn();
    if (saved?.userId === this.userId) {
      writeReturn(null);
      const draft = saved.draft as Form | null;
      if (draft?.questions) {
        nextKey = Math.max(nextKey, ...draft.questions.map((q) => q.key + 1));
        this.form.set({ ...draft, questions: draft.questions.map((q) => ({ ...q, uploading: [] })) });
        this.dirty.set(true);
        this.success.set('Your unsaved work has been restored.');
        return;
      }
    }
    const id = Number(this.route.snapshot.queryParamMap.get('assignmentId'));
    if (id) this.load(id);
  }

  // ---------- editing ----------

  patch(change: Partial<Form>) {
    this.form.update((f) => ({ ...f, ...change }));
    this.dirty.set(true);
    this.success.set('');
  }

  edit(key: number, change: Partial<Question> | ((q: Question) => Partial<Question>), dirty = true) {
    this.form.update((f) => ({
      ...f,
      questions: f.questions.map((q) => q.key === key ? { ...q, ...(typeof change === 'function' ? change(q) : change) } : q),
    }));
    if (dirty) { this.dirty.set(true); this.success.set(''); }
  }

  add() { this.patch({ questions: [...this.form().questions, blank()] }); }

  duplicate(index: number) {
    const questions = [...this.form().questions];
    // both point at the same upload for now; the server gives the copy its own file on save
    questions.splice(index + 1, 0, { ...questions[index], key: nextKey++, uploading: [] });
    this.patch({ questions });
  }

  async remove(q: Question) {
    const hasContent = q.text.trim() || q.modelAnswer.trim() || q.questionFile || q.answerFile;
    if (hasContent && !(await this.ask('Delete question?', 'This question and its files will be removed.', 'Delete'))) return;
    this.patch({ questions: this.form().questions.filter((x) => x.key !== q.key) });
  }

  pickDate(input: HTMLInputElement) {
    try { input.showPicker(); } catch { input.focus(); }
  }

  // ---------- files ----------

  drop(event: DragEvent, key: number, side: Side) {
    event.preventDefault();
    if (!this.locked() || side === 'answer') this.upload(event.dataTransfer?.files ?? null, key, side);
  }

  upload(files: FileList | null, key: number, side: Side) {
    const file = files?.[0];
    if (!file) return;
    const fail = (message: string) =>
      this.edit(key, (q) => ({ [`${side}Error`]: message, uploading: q.uploading.filter((s) => s !== side) }), false);
    if (!/\.(pdf|docx?)$/i.test(file.name)) return fail('This file type is not supported. Upload a PDF, DOC or DOCX file.');
    if (file.size > 10 * 1024 * 1024) return fail('The file is larger than 10 MB. Upload a smaller file.');
    if (!file.size) return fail('This file is empty. Upload a different file.');
    this.edit(key, (q) => ({ [`${side}Error`]: '', uploading: [...q.uploading, side] }), false);
    this.api.uploadFile(this.courseId, file).subscribe({
      next: (stored) => this.edit(key, (q) => ({ [`${side}File`]: stored, uploading: q.uploading.filter((s) => s !== side) })),
      error: (e: HttpErrorResponse) =>
        fail(e.status === 400 && e.error?.message ? e.error.message : 'The file could not be uploaded. Try again.'),
    });
  }

  download(source: Observable<Blob>, name: string) {
    source.subscribe({
      next: (blob) => {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      },
      error: () => this.error.set(`The uploaded file “${name}” is unavailable.`),
    });
  }

  openFile(file: AssignmentFile) { this.download(this.api.builderFile(this.courseId, file.id), file.name); }
  openSubmissionFile(s: AssignmentSubmission, i: number) { this.download(this.api.submissionFile(s.id, i), s.files[i]); }
  size(bytes: number) { return bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1)} MB`; }

  // ---------- save / load ----------

  /** Message under a question block after a Save attempt. */
  questionProblem(q: Question) {
    if (q.text.length > 2000) return 'Question text cannot exceed 2000 characters.';
    if (this.form().textReply && q.modelAnswer.length > 5000) return 'Answer cannot exceed 5000 characters';
    return this.submitted() && !q.text.trim() && !q.questionFile ? 'Enter the question text or upload a question file.' : '';
  }

  save() {
    if (!this.canSave()) return; // also swallows repeated clicks
    this.submitted.set(true);
    this.error.set('');
    const f = this.form();
    if (!f.questions.length) return this.error.set('Add at least one question.');
    if (this.replyError() || this.pointsError() || this.dueError() || f.questions.some((q) => this.questionProblem(q))) {
      return this.error.set('Fix the highlighted fields, then save again.');
    }
    const originalDay = f.originalDueAt ? localDate(new Date(f.originalDueAt)) : '';
    const body: AssignmentSave = {
      requestKey: f.requestKey,
      title: f.title.trim(), // blank: the server names it
      sectionId: this.sectionId,
      revision: f.revision,
      textReply: f.textReply,
      fileReply: f.fileReply,
      points: f.points.trim() ? +f.points : null,
      // end of the chosen day; an untouched date is sent back exactly as it was
      dueAt: !f.dueDate ? null : f.dueDate === originalDay ? f.originalDueAt : new Date(`${f.dueDate}T23:59:59.999`).toISOString(),
      questions: f.questions.map((q) => ({
        text: q.text,
        questionFileId: q.questionFile?.id ?? null,
        modelAnswer: f.textReply ? q.modelAnswer : '',
        answerFileId: f.fileReply ? q.answerFile?.id ?? null : null,
      })),
    };
    this.busy.set(true);
    this.api.save(this.courseId, f.id, body).subscribe({
      next: (detail) => {
        this.show(detail);
        this.success.set('Assignment saved successfully.');
      },
      error: (e) => this.fail(e),
    });
  }

  private load(id: number) {
    this.busy.set(true);
    this.api.detail(id).subscribe({
      next: (detail) => {
        this.show(detail);
        if (detail.questions.some((q) => q.questionFile?.available === false)) {
          this.error.set('An uploaded question file is unavailable. Upload it again.');
        }
      },
      error: (e) => this.fail(e),
    });
  }

  private show(d: AssignmentDetail) {
    if (this.form().id !== d.id) { this.tab.set('build'); this.submissions.set(null); }
    this.form.set({
      id: d.id, title: d.title, revision: d.revision, requestKey: newForm().requestKey, attemptCount: d.attemptCount,
      textReply: d.textReply, fileReply: d.fileReply, points: d.points?.toString() ?? '',
      dueDate: d.dueAt ? localDate(new Date(d.dueAt)) : '', originalDueAt: d.dueAt,
      questions: d.questions.map((q) => ({
        ...blank(), text: q.text, modelAnswer: q.modelAnswer ?? '',
        questionFile: q.questionFile, answerFile: q.answerFile,
      })),
    });
    this.dirty.set(false);
    this.busy.set(false);
    this.submitted.set(false);
  }

  // ---------- review ----------

  maxScore() {
    const f = this.form();
    return f.points ? +f.points * f.questions.length : 100;
  }

  showSubmissions() {
    this.tab.set('review');
    this.submissions.set(null);
    this.error.set('');
    this.api.submissions(this.form().id!).subscribe({
      next: (list) => {
        this.submissions.set(list);
        this.reviews.set(Object.fromEntries(list.map((s) => [s.id, {
          score: s.score?.toString() ?? '', passed: s.passed ?? true, feedback: s.feedback ?? '', error: '', busy: false,
        }])));
      },
      error: (e) => { this.submissions.set([]); this.fail(e); },
    });
  }

  setReview(id: number, change: Partial<Review>) {
    this.reviews.update((r) => ({ ...r, [id]: { ...r[id], ...change } }));
  }

  saveScore(s: AssignmentSubmission) {
    const r = this.reviews()[s.id];
    if (r.busy) return;
    const max = this.maxScore();
    if (!/^\d+$/.test(r.score.trim()) || +r.score > max) {
      return this.setReview(s.id, { error: `Enter a whole number from 0 to ${max}.` });
    }
    this.setReview(s.id, { busy: true, error: '' });
    this.api.review(s.id, { score: +r.score, passed: r.passed, feedback: r.feedback }).subscribe({
      next: (updated) => {
        this.submissions.update((list) => list!.map((x) => x.id === updated.id ? updated : x));
        this.setReview(s.id, { busy: false });
        this.success.set('Score saved.');
      },
      error: (e: HttpErrorResponse) => this.setReview(s.id, { busy: false, error: this.describe(e) }),
    });
  }

  // ---------- leaving ----------

  canLeave(): boolean | Promise<boolean> {
    // the interceptor has cleared the session: keep the work and come back after login
    if (!this.tokens.getToken()) {
      writeReturn({
        userId: this.userId, url: this.pageUrl,
        at: Date.now(), draft: this.dirty() ? this.form() : null,
      });
      return true;
    }
    return !this.dirty() || this.ask('Leave without saving?', 'Your unsaved changes will be lost.', 'Leave');
  }

  @HostListener('window:beforeunload', ['$event'])
  warn(event: BeforeUnloadEvent) { if (this.dirty()) event.preventDefault(); }

  answerConfirm(ok: boolean) {
    const open = this.confirm();
    this.confirm.set(null);
    open?.done(ok);
  }

  private ask(title: string, message: string, action: string) {
    this.confirm()?.done(false);
    return new Promise<boolean>((done) => this.confirm.set({ title, message, action, done }));
  }

  private describe(e: HttpErrorResponse) {
    if ([0, 502, 503, 504].includes(e.status)) return 'The server is unavailable. Your work is still here; please try again.';
    return e.status < 500 && e.error?.message ? e.error.message : 'Something went wrong. Please try again.';
  }

  private fail(e: HttpErrorResponse) {
    this.busy.set(false);
    this.error.set(this.describe(e));
  }
}
