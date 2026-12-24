import { ComponentFixture, TestBed } from '@angular/core/testing';

import { DiscussionForums } from './discussion-forums';

describe('DiscussionForums', () => {
  let component: DiscussionForums;
  let fixture: ComponentFixture<DiscussionForums>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [DiscussionForums],
    }).compileComponents();

    fixture = TestBed.createComponent(DiscussionForums);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
