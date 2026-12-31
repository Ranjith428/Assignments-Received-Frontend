import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';
import { environment } from '../../environments/environment';

export interface AssignmentSummary { id: number; title: string; dueAt: string | null; sectionId: number | null; }
export interface AssignmentFile { id: string; name: string; size: number; available: boolean; }
export interface AssignmentQuestion {
  text: string; questionFile: AssignmentFile | null; modelAnswer: string | null; answerFile: AssignmentFile | null;
}
export interface AssignmentDetail {
  id: number; title: string; revision: number; textReply: boolean; fileReply: boolean; points: number | null;
  dueAt: string | null; attemptCount: number; questions: AssignmentQuestion[];
}
export interface AssignmentSave {
  requestKey: string; title: string; sectionId: number | null; revision: number | null; textReply: boolean; fileReply: boolean;
  points: number | null; dueAt: string | null;
  questions: { text: string; questionFileId: string | null; modelAnswer: string; answerFileId: string | null }[];
}
export interface AssignmentSubmission {
  id: number; learnerName: string; attemptNo: number; status: 'IN_PROGRESS' | 'SUBMITTED' | 'REVIEWED'; timeSpentSeconds: number;
  submittedAt: string | null; score: number | null; passed: boolean | null; feedback: string | null;
  answers: Record<number, string>; files: Record<number, string>;
}
export interface AssignmentView extends Omit<AssignmentSummary, 'sectionId'> {
  open: boolean; maxAttempts: number; textReply: boolean; fileReply: boolean; maxScore: number;
  questions: string[]; questionFiles: Record<number, string>; submission: AssignmentSubmission | null;
}

@Injectable({ providedIn: 'root' })
export class AssignmentService {
  private readonly http = inject(HttpClient);
  private readonly api = `${environment.apiBaseUrl}/api`;

  list(courseId: number) { return this.data(this.http.get<{ data: AssignmentSummary[] }>(`${this.api}/courses/${courseId}/assignments`)); }
  view(id: number) { return this.data(this.http.get<{ data: AssignmentView }>(`${this.api}/assignments/${id}`)); }
  action(id: number, action: 'start' | 'cancel' | 'submit', body: object = {}) {
    return this.data(this.http.post<{ data: AssignmentView }>(`${this.api}/assignments/${id}/${action}`, body));
  }
  upload(id: number, question: number, file: File) {
    const form = new FormData();
    form.append('file', file);
    return this.data(this.http.post<{ data: AssignmentView }>(`${this.api}/assignments/${id}/files/${question}`, form));
  }
  removeFile(id: number, question: number) {
    return this.data(this.http.delete<{ data: AssignmentView }>(`${this.api}/assignments/${id}/files/${question}`));
  }
  // ---------- Admin / Instructor ----------
  detail(id: number) { return this.data(this.http.get<{ data: AssignmentDetail }>(`${this.api}/assignments/${id}/manage`)); }
  save(courseId: number, id: number | null, body: AssignmentSave) {
    return this.data(id === null
      ? this.http.post<{ data: AssignmentDetail }>(`${this.api}/courses/${courseId}/assignments`, body)
      : this.http.put<{ data: AssignmentDetail }>(`${this.api}/assignments/${id}`, body));
  }
  delete(id: number) { return this.http.delete<void>(`${this.api}/assignments/${id}`); }
  uploadFile(courseId: number, file: File) {
    const form = new FormData();
    form.append('file', file);
    return this.data(this.http.post<{ data: AssignmentFile }>(`${this.api}/courses/${courseId}/assignment-files`, form));
  }
  builderFile(courseId: number, fileId: string) {
    return this.http.get(`${this.api}/courses/${courseId}/assignment-files/${fileId}`, { responseType: 'blob' });
  }
  questionFile(id: number, question: number) {
    return this.http.get(`${this.api}/assignments/${id}/questions/${question}/file`, { responseType: 'blob' });
  }
  submissions(id: number) {
    return this.data(this.http.get<{ data: AssignmentSubmission[] }>(`${this.api}/assignments/${id}/submissions`));
  }
  review(submissionId: number, body: { score: number; passed: boolean; feedback: string }) {
    return this.data(this.http.put<{ data: AssignmentSubmission }>(`${this.api}/assignments/submissions/${submissionId}/review`, body));
  }
  submissionFile(submissionId: number, question: number) {
    return this.http.get(`${this.api}/assignments/submissions/${submissionId}/files/${question}`, { responseType: 'blob' });
  }

  private data<T>(source: Observable<{ data: T }>) { return source.pipe(map((r) => r.data)); }
}
