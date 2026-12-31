import { Component, HostListener, OnDestroy, computed, inject, input, output, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { A11yModule } from '@angular/cdk/a11y';
import { Subscription, finalize } from 'rxjs';
import { AuthService } from '../../services/auth';
import { BillingInfoPayload } from '../../services/package.service';
import { Bank, BankChallenge, OnlineBankingService } from '../../services/online-banking.service';

/** The billing form values, or the names of the fields still missing. */
export type BillingResult = { billing: BillingInfoPayload } | { missing: string[] };

type Stage = 'closed' | 'banks' | 'login' | 'otp';

const SEARCH_LIMIT = 100;
const LOGOS = new Set(['SBI', 'HDFC', 'ICICI', 'AXIS', 'CANARA', 'INDIAN']);
/** Banks without a local logo file: the icon is loaded from the bank's website domain. */
const ICON_DOMAINS: Record<string, string> = {
  KOTAK: 'kotak.com',
  PNB: 'pnbindia.in',
  BOB: 'bankofbaroda.in',
  UNION: 'unionbankofindia.co.in',
  IDFC: 'idfcfirstbank.com',
  YES: 'yesbank.in',
  INDUSIND: 'indusind.com',
};

/**
 * Online banking payment method: the radio row plus the popups (bank -> login -> OTP).
 * The server verifies the bank login and OTP and assigns the package.
 */
@Component({
  selector: 'app-online-banking',
  imports: [ReactiveFormsModule, A11yModule],
  templateUrl: './online-banking.html',
  styleUrl: './online-banking.css',
  host: { class: 'block' },
})
export class OnlineBanking implements OnDestroy {
  private readonly api = inject(OnlineBankingService);
  private readonly auth = inject(AuthService);

  readonly packageId = input.required<number>();
  readonly billingProvider = input.required<() => BillingResult>();
  readonly checked = input(false);

  readonly chosen = output<void>();
  readonly paid = output<void>();

  protected readonly stage = signal<Stage>('closed');
  protected readonly busy = signal(false);
  protected readonly resending = signal(false);
  protected readonly error = signal('');
  protected readonly notice = signal('');

  // ---- Bank list -------------------------------------------------------------
  private readonly banks = signal<Bank[]>([]);
  protected readonly banksLoading = signal(false);
  protected readonly banksError = signal('');
  protected readonly searchText = signal('');
  protected readonly showAllBanks = signal(false);
  protected readonly selectedBank = signal<Bank | null>(null);
  protected readonly missingBilling = signal<string[]>([]);

  protected readonly searchError = computed(() =>
    this.searchText().length > SEARCH_LIMIT ? 'Search text cannot exceed 100 characters.' : '',
  );

  /** A search covers every bank; otherwise only the featured ones until "View all banks". */
  protected readonly visibleBanks = computed(() => {
    const query = this.searchError() ? '' : this.searchText().trim().toLowerCase();
    if (query) {
      return this.banks().filter(
        (b) => b.name.toLowerCase().includes(query) || b.shortName.toLowerCase().includes(query),
      );
    }
    return this.showAllBanks() ? this.banks() : this.banks().filter((b) => b.featured);
  });

  // ---- Forms ---------------------------------------------------------------
  protected readonly loginForm = new FormGroup({
    userId: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.maxLength(50)] }),
    password: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.maxLength(50)] }),
  });
  protected readonly otp = new FormControl('', {
    nonNullable: true,
    validators: [Validators.required, Validators.pattern(/^\d{6}$/)],
  });
  protected readonly showPassword = signal(false);

  // ---- OTP session -----------------------------------------------------------
  private challengeId = '';
  protected readonly resendIn = signal(0);
  private resendTimer: ReturnType<typeof setInterval> | null = null;
  private request?: Subscription;

  ngOnDestroy(): void {
    this.reset();
  }

  // ---- Open / close ------------------------------------------------------------

  open(): void {
    this.chosen.emit();
    this.reset();
    this.searchText.set('');
    this.showAllBanks.set(false);
    this.stage.set('banks');
    if (!this.banks().length) this.loadBanks();
  }

  /** Back button / backdrop: return to the Payment Methods page. */
  protected close(): void {
    if (this.busy()) return;
    this.reset();
    this.stage.set('closed');
  }

  @HostListener('document:keydown.escape')
  protected onEscape(): void {
    if (this.stage() === 'banks') this.close();
    else if (this.stage() === 'login') this.cancelLogin();
    else if (this.stage() === 'otp') this.cancelOtp();
  }

  @HostListener('window:beforeunload', ['$event'])
  protected onBeforeUnload(event: BeforeUnloadEvent): void {
    if (this.stage() !== 'closed') event.preventDefault();
  }

  /** Used by the route's canDeactivate guard. No token = session expired, so never block that redirect. */
  canLeave(): boolean {
    return (
      this.stage() === 'closed' ||
      !this.auth.token() ||
      window.confirm('Your online banking payment is not finished. Are you sure you want to leave this page?')
    );
  }

  // ---- Step 1: choose a bank -----------------------------------------------------

  protected loadBanks(): void {
    this.banksLoading.set(true);
    this.banksError.set('');
    this.api
      .banks()
      .pipe(finalize(() => this.banksLoading.set(false)))
      .subscribe({
        next: (banks) => this.banks.set(banks),
        error: (error) => this.banksError.set(this.messageFor(error)),
      });
  }

  protected logoFor(bank: Bank): string {
    return LOGOS.has(bank.code) ? `imgcomponent/banks/${bank.code.toLowerCase()}.png` : '';
  }

  protected iconFor(bank: Bank): string {
    const domain = ICON_DOMAINS[bank.code];
    return domain ? `https://www.google.com/s2/favicons?domain=${domain}&sz=128` : '';
  }

  protected chooseBank(bank: Bank): void {
    if (this.stage() !== 'banks') return; // repeated clicks open the login once
    this.selectedBank.set(bank);
    // Ask for missing billing details now, before any bank credentials are typed.
    const result = this.billingProvider()();
    if ('missing' in result) {
      this.missingBilling.set(result.missing);
      return;
    }
    this.missingBilling.set([]);
    this.error.set('');
    this.stage.set('login');
  }

  // ---- Step 2: bank login -----------------------------------------------------------

  protected userIdError(): string {
    const control = this.loginForm.controls.userId;
    if (control.hasError('maxlength')) return 'User ID must not exceed 50 characters.';
    return control.touched && !control.value.trim() ? 'Enter a valid User ID.' : '';
  }

  protected passwordError(): string {
    const control = this.loginForm.controls.password;
    if (control.hasError('maxlength')) return 'Password must not exceed 50 characters.';
    return control.touched && !control.value ? 'Enter your password.' : '';
  }

  protected submitLogin(): void {
    this.loginForm.markAllAsTouched();
    const bank = this.selectedBank();
    const { userId, password } = this.loginForm.getRawValue();
    if (this.busy() || !bank || this.loginForm.invalid || !userId.trim()) return;

    this.busy.set(true);
    this.error.set('');
    this.request = this.api
      .login({ packageId: this.packageId(), bankCode: bank.code, userId: userId.trim(), password })
      .pipe(finalize(() => this.busy.set(false)))
      .subscribe({
        next: (challenge) => {
          this.clearForms();
          this.startChallenge(challenge);
          this.stage.set('otp');
        },
        error: (error) => {
          this.loginForm.controls.password.reset();
          this.showPassword.set(false);
          this.error.set(this.messageFor(error));
        },
      });
  }

  /** Cancel on the login screen returns to bank selection. */
  protected cancelLogin(): void {
    this.request?.unsubscribe();
    this.clearForms();
    this.error.set('');
    this.stage.set('banks');
  }

  // ---- Step 3: OTP ----------------------------------------------------------------

  protected onOtpInput(event: Event): void {
    const field = event.target as HTMLInputElement;
    field.value = field.value.replace(/\D/g, '').slice(0, 6);
    this.otp.setValue(field.value);
    this.error.set('');
  }

  protected resendOtp(): void {
    if (this.resendIn() > 0 || this.resending() || this.busy()) return;
    this.resending.set(true);
    this.error.set('');
    this.notice.set('');
    this.request = this.api
      .resendOtp(this.challengeId)
      .pipe(finalize(() => this.resending.set(false)))
      .subscribe({
        next: (challenge) => {
          this.otp.reset();
          this.startChallenge(challenge);
          this.notice.set('A new OTP has been issued.');
        },
        error: (error) => this.handleOtpError(error),
      });
  }

  protected verify(): void {
    if (this.busy() || !this.otp.value) return;
    this.notice.set('');
    if (this.otp.invalid) {
      this.error.set('Enter a valid OTP.');
      return;
    }
    const result = this.billingProvider()();
    if ('missing' in result) {
      this.error.set(`Please complete the required details: ${result.missing.join(', ')}.`);
      return;
    }

    this.busy.set(true);
    this.error.set('');
    this.request = this.api
      .verifyOtp(this.challengeId, this.otp.value, result.billing)
      .pipe(finalize(() => this.busy.set(false)))
      .subscribe({
        next: () => {
          this.reset();
          this.stage.set('closed');
          this.paid.emit();
        },
        error: (error) => this.handleOtpError(error),
      });
  }

  /** Cancel on the OTP screen returns to the bank login screen. */
  protected cancelOtp(): void {
    if (this.busy()) return;
    this.request?.unsubscribe();
    this.clearForms();
    this.error.set('');
    this.notice.set('');
    this.stage.set('login');
  }

  private handleOtpError(error: { status?: number; error?: { message?: string } }): void {
    this.otp.reset();
    this.error.set(this.messageFor(error));
    // 410 = the bank session is over: start again from the login screen.
    if (error?.status === 410) this.stage.set('login');
  }

  // ---- Helpers -----------------------------------------------------------------

  private startChallenge(challenge: BankChallenge): void {
    this.challengeId = challenge.challengeId;
    this.stopTimer();
    this.resendIn.set(challenge.resendAfterSeconds);
    this.resendTimer = setInterval(() => {
      this.resendIn.update((seconds) => Math.max(0, seconds - 1));
      if (this.resendIn() === 0) this.stopTimer();
    }, 1000);
  }

  private messageFor(error: { status?: number; error?: { message?: string } }): string {
    const status = error?.status ?? 0;
    const message = error?.error?.message;
    if (status === 0) return 'Please check your internet connection and try again.';
    if (status === 401) {
      // The auth interceptor is already redirecting to the Login page.
      this.reset();
      this.stage.set('closed');
      window.alert('Your session has expired. Please log in again.');
      return '';
    }
    if (status === 502 || status === 503 || status === 504) {
      return message || 'The bank server is unavailable. Please try again later.';
    }
    if (status >= 500) {
      return 'Unable to complete the requested action due to a server error. Please try again later.';
    }
    return message || 'Payment failed. Please try again.';
  }

  private clearForms(): void {
    this.loginForm.reset();
    this.otp.reset();
    this.showPassword.set(false);
  }

  private reset(): void {
    this.request?.unsubscribe();
    this.stopTimer();
    this.clearForms();
    this.error.set('');
    this.notice.set('');
    this.missingBilling.set([]);
    this.selectedBank.set(null);
  }

  private stopTimer(): void {
    if (this.resendTimer !== null) {
      clearInterval(this.resendTimer);
      this.resendTimer = null;
    }
  }
}
