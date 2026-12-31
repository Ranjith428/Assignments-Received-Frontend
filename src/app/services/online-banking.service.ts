import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';
import { BillingInfoPayload, MySubscription } from './package.service';

export interface Bank {
  code: string;
  name: string;
  shortName: string;
  /** Shown before "View all banks". */
  featured: boolean;
}

export interface BankChallenge {
  challengeId: string;
  expiresInSeconds: number;
  resendAfterSeconds: number;
}

export interface BankLoginPayload {
  packageId: number;
  bankCode: string;
  userId: string;
  password: string;
}

/** HTTP calls for /api/payments/online-banking/**. Stateless. */
@Injectable({ providedIn: 'root' })
export class OnlineBankingService {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = `${environment.apiBaseUrl}/api/payments/online-banking`;

  banks(search = ''): Observable<Bank[]> {
    const params = search ? new HttpParams().set('search', search) : undefined;
    return this.http.get<Bank[]>(`${this.baseUrl}/banks`, { params });
  }

  login(payload: BankLoginPayload): Observable<BankChallenge> {
    return this.http.post<BankChallenge>(`${this.baseUrl}/login`, payload);
  }

  resendOtp(challengeId: string): Observable<BankChallenge> {
    return this.http.post<BankChallenge>(`${this.baseUrl}/resend-otp`, { challengeId });
  }

  verifyOtp(challengeId: string, otp: string, billing: BillingInfoPayload): Observable<MySubscription> {
    return this.http.post<MySubscription>(`${this.baseUrl}/verify-otp`, { challengeId, otp, billing });
  }
}
