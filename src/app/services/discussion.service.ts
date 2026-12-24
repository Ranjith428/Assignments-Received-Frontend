import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { map } from 'rxjs';
import { environment } from '../../environments/environment';

export type Audience = 'LEARNER' | 'INSTRUCTOR' | 'ADMIN';
export interface Discussion { id: number; subject: string; description: string; audiences: Audience[]; replies: number; }
export interface DiscussionMessage { id: number; authorName: string; body: string; createdAt: string; }
export type DiscussionInput = Pick<Discussion, 'subject' | 'description' | 'audiences'>;
export interface Attachment { id: number; authorName: string; fileName: string; createdAt: string; }
interface Api<T> { data: T; message: string; }

@Injectable({ providedIn: 'root' })
export class DiscussionService {
  private readonly http = inject(HttpClient);
  private readonly url = `${environment.apiBaseUrl}/api/discussions`;

  list() {
    return this.http.get<Api<{ canManage: boolean; items: Discussion[] }>>(this.url).pipe(map((r) => r.data));
  }
  save(body: DiscussionInput, id?: number) {
    return id
      ? this.http.put<Api<Discussion>>(`${this.url}/${id}`, body)
      : this.http.post<Api<Discussion>>(this.url, body);
  }
  remove(id: number) {
    return this.http.delete<Api<void>>(`${this.url}/${id}`);
  }
  messages(id: number) {
    return this.http.get<Api<DiscussionMessage[]>>(`${this.url}/${id}/messages`).pipe(map((r) => r.data));
  }
  send(id: number, body: string) {
    return this.http.post<Api<DiscussionMessage>>(`${this.url}/${id}/messages`, { body }).pipe(map((r) => r.data));
  }
  attachments(id: number) {
    return this.http.get<Api<Attachment[]>>(`${this.url}/${id}/attachments`).pipe(map((r) => r.data));
  }
  upload(id: number, file: File) {
    const form = new FormData();
    form.append('file', file);
    return this.http.post<Api<Attachment>>(`${this.url}/${id}/attachments`, form).pipe(map((r) => r.data));
  }
  download(id: number, attachmentId: number) {
    return this.http.get(`${this.url}/${id}/attachments/${attachmentId}`, { responseType: 'blob' });
  }
  unmuted() {
    return this.http.get<Api<number[]>>(`${this.url}/notifications/unmuted`).pipe(map((r) => r.data));
  }
  setMuted(id: number, muted: boolean) {
    return this.http.put<Api<unknown>>(`${this.url}/${id}/notifications`, { muted });
  }
}