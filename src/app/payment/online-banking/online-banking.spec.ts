import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { OnlineBanking } from './online-banking';

describe('OnlineBanking', () => {
  let fixture: ComponentFixture<OnlineBanking>;
  let http: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [OnlineBanking],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();

    fixture = TestBed.createComponent(OnlineBanking);
    http = TestBed.inject(HttpTestingController);
    fixture.componentRef.setInput('packageId', 1);
    fixture.componentRef.setInput('billingProvider', () => ({ missing: ['Country'] }));
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(fixture.componentInstance).toBeTruthy();
  });

  it('loads the banks when the popup opens', () => {
    fixture.componentInstance.open();
    http.expectOne((r) => r.url.endsWith('/api/payments/online-banking/banks')).flush([]);
    http.verify();
  });
});
