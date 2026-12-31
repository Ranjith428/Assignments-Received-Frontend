import { ChangeDetectionStrategy, Component, ElementRef, HostListener, computed, inject, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, ActivatedRouteSnapshot, NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { EMPTY, interval, timer } from 'rxjs';
import { catchError, filter, map, startWith, switchMap } from 'rxjs/operators';

import { AuthService,FEATURE } from '../../services/auth';
import { ADMIN_MENU, AdminMenuItem, isMenuVisible } from '../../config/admin-menu';
import { PackageService } from '../../services/package.service';
import { RolePageState } from '../../services/role.service';
import { DiscussionForums } from '../../discussion-forums/discussion-forums';
import { Location } from '@angular/common';

/** One item of the header breadcrumb. `link: null` = not clickable. */
interface Breadcrumb {
  label: string;
  link: string[] | null;
  queryParams?: Record<string, string>;
  plain?: boolean;
  /** Click handler for crumbs that change in-page state instead of the URL. */
  action?: () => void;
}

interface HeaderNotification {
  id: number;
  title: string;
  time: string;
  read: boolean;
}

interface SearchResult {
  label: string;
  link: AdminMenuItem['route'];
  keywords: string;
}

@Component({
  selector: 'app-admin-dashboard',
  imports: [RouterLink, RouterLinkActive, RouterOutlet, DiscussionForums],
  templateUrl: './admin-dashboard.html',
  styleUrl: './admin-dashboard.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminDashboard {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly activatedRoute = inject(ActivatedRoute);
  private readonly packagesApi = inject(PackageService);
  private readonly rolePageState = inject(RolePageState);
  private readonly location = inject(Location);

  goBack(): void { this.location.back(); }

  // ---------- sidebar menu (role / package based) ----------
  readonly isCompanyAdmin = this.auth.isCompanyAdmin;

  readonly base = computed(() => (this.auth.isLearner() ? '/learner-dashboard' : '/admin-dashboard'));

  readonly menuItems = computed(() => ADMIN_MENU.filter((item) => isMenuVisible(item, this.auth)));

  isMenuActive(item: AdminMenuItem): boolean {
    if (!item.activeRoutes) {
      return false;
    }
    const path = this.currentUrl().split('#')[0].split('?')[0].replace(/\/$/, '');
    return item.activeRoutes.some((route) => path === `${this.base()}/${route}`);
  }

  constructor() {
    // Re-read permissions every 5 minutes so menus update without logging in again.
    timer(5 * 60_000, 5 * 60_000)
      .pipe(
        switchMap(() => this.auth.refreshPermissions().pipe(catchError(() => EMPTY))),
        takeUntilDestroyed(),
      )
      .subscribe();

    // Online Users heartbeat.
    timer(0, 45_000)
      .pipe(
        switchMap(() => this.auth.sendHeartbeat().pipe(catchError(() => EMPTY))),
        takeUntilDestroyed(),
      )
      .subscribe();
  }

  // ---------- header: identity ----------
  readonly displayName = this.auth.displayName;
  readonly roleLabel = computed(() => this.auth.user()?.role ?? '');
  readonly isLearner = this.auth.isLearner;

  readonly headerName = computed(() => this.auth.user()?.firstName?.trim() || this.displayName());

  readonly initials = computed(() => {
    const parts = this.displayName().trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    const first = parts[0].charAt(0);
    const last = parts.length > 1 ? parts[parts.length - 1].charAt(0) : '';
    return (first + last).toUpperCase();
  });

  // ---------- header: package "days left" countdown ----------
  private readonly subscription = toSignal(
    timer(0, 5 * 60_000).pipe(
      switchMap(() => (!this.isCompanyAdmin() ? EMPTY :
        this.packagesApi.getMySubscription().pipe(
          map((s) => ({ s, fetchedAt: Date.now() })),
          catchError((err) => {
            console.error('my-subscription failed', err);
            return EMPTY;
          }),
        ))),
    ),
    { initialValue: null },
  );

  private readonly nowMs = toSignal(
    interval(1000).pipe(map(() => Date.now()), startWith(Date.now())),
    { initialValue: Date.now() },
  );

  readonly packageCountdown = computed(() => {
    const data = this.subscription();
    const expiresAt = data?.s.expiresAt;
    if (!data || !expiresAt) return null;
    const { s, fetchedAt } = data;
    // expiresAt and serverTime are both server-clock values, so the difference is timezone-safe.
    const msLeftAtFetch = new Date(expiresAt).getTime() - new Date(s.serverTime).getTime();
    const msLeft = Math.max(0, msLeftAtFetch - (this.nowMs() - fetchedAt));
    const totalSeconds = Math.floor(msLeft / 1000);
    const days = Math.floor(totalSeconds / 86_400);
    const pad = (n: number): string => String(n).padStart(2, '0');
    return {
      expired: msLeft <= 0,
      expiringSoon: msLeft > 0 && days < 3,
      packageName: s.packageName,
      daysLabel: `${pad(days)} ${days === 1 ? 'day' : 'days'}`,
      hours: `${pad(Math.floor((totalSeconds % 86_400) / 3600))}:${pad(Math.floor((totalSeconds % 3600) / 60))}:${pad(totalSeconds % 60)}`,
    };
  });

  // ---------- header: breadcrumb ----------
  private readonly currentUrl = toSignal(
    this.router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
      map(event => event.urlAfterRedirects),
      startWith(this.router.url),
    ),
    { initialValue: this.router.url },
  );

  protected readonly isHomePage = computed(() =>
    /^\/(admin-dashboard(\/admin-dashboard-home)?|learner-dashboard(\/home)?)\/?$/.test(
      this.currentUrl().split('#')[0].split('?')[0],
    ),
  );

  /** Ebook editor is full screen: no header, nav only on hover. */
  readonly isEbookPage = computed(() =>
    /\/sections\/\d+\/ebook(\/\d+)?\/?$/.test(this.currentUrl().split('#')[0].split('?')[0]),
  );

  readonly breadcrumbs = computed<Breadcrumb[]>(() => {
    const [rawPath, query = ''] = this.currentUrl().split('#')[0].split('?');
    const path = rawPath.replace(/^\/learner-dashboard/, '/admin-dashboard');
    const params = new URLSearchParams(query);
    const base = this.base();
    const homeLink = [base, this.isLearner() ? 'home' : 'admin-dashboard-home'];
    const courseList = [base, 'courses'];

    if (this.isHomePage()) {
      return [{ label: 'Dashboard', link: null, plain: true }];
    }

    if (/^\/admin-dashboard\/course-report\/?$/.test(path)) {
      return [
        { label: 'Report', link: null, plain: true },
        { label: 'Course Report', link: null, plain: true },
      ];
    }
    if (/^\/admin-dashboard\/learner-report\/?$/.test(path)) {
      return [
        { label: 'Report', link: null, plain: true },
        { label: 'Learner Report', link: null, plain: true },
      ];
    }

    const isOrganizeRoute = /^\/admin-dashboard\/courses\/\d+\/organize\/?$/.test(path);

    if (isOrganizeRoute || /^\/admin-dashboard\/courses\/?$/.test(path)) {
      if (isOrganizeRoute || params.has('organize')) {
        return [
          { label: 'Course List', link: courseList, plain: true },
          { label: 'Organize Modules', link: null, plain: true },
        ];
      }
      return [{ label: 'Course List', link: null, plain: true }];
    }

    if (/^\/admin-dashboard\/courses\/\d+\/enrollments\/?$/.test(path)) {
      return [
        { label: 'Course Module', link: courseList, plain: true },
        { label: 'Course List', link: courseList, plain: true },
        { label: 'Enrolled Course List', link: null, plain: true },
      ];
    }

    const previewMatch =
      /^\/admin-dashboard\/courses\/(\d+)\/preview\/?$/.exec(path) ??
      /^\/admin-dashboard\/courses\/(\d+)\/sections\/\d+\/content\/?$/.exec(path);
    if (previewMatch) {
      const crumbs: Breadcrumb[] = [{ label: 'Course List', link: courseList, plain: true }];
      if (this.auth.can(FEATURE.COURSE_ORGANIZE, 'update')) {
        crumbs.push({
          label: 'Organize Modules',
          link: courseList,
          queryParams: { organize: previewMatch[1] },
          plain: true,
        });
      }
      crumbs.push({ label: 'Course Preview', link: null, plain: true });
      return crumbs;
    }

    const quizMatch = /^\/admin-dashboard\/courses\/(\d+)\/sections\/\d+\/question-banks\/\d+\/attempt\/?$/.exec(path);
    if (quizMatch) {
      return [
        { label: 'Course List', link: courseList, plain: true },
        { label: 'Course Preview', link: [base, 'courses', quizMatch[1], 'preview'], plain: true },
        { label: 'Quiz', link: null, plain: true },
      ];
    }

    const ebookMatch = /^\/admin-dashboard\/courses\/(\d+)\/sections\/\d+\/ebook(\/\d+)?\/?$/.exec(path);
    if (ebookMatch) {
      return [
        { label: 'Course List', link: courseList, plain: true },
        { label: 'Organize Modules', link: courseList, queryParams: { organize: ebookMatch[1] }, plain: true },
        { label: 'E-Book', link: null, plain: true },
        { label: ebookMatch[2] ? 'Edit E-Book' : 'Blank E-Book', link: null, plain: true },
      ];
    }

    const assignmentMatch = /^\/admin-dashboard\/courses\/(\d+)\/assignment-management\/?$/.exec(path);
    if (assignmentMatch) {
      return [
        { label: 'Course List', link: courseList, plain: true },
        { label: 'Organize Modules', link: courseList, queryParams: { organize: assignmentMatch[1] }, plain: true },
        { label: 'Assignment Management', link: null, plain: true },
      ];
    }

    const certificateMatch = /^\/admin-dashboard\/courses\/(\d+)\/certificate\/?$/.exec(path);
    if (certificateMatch) {
      return [
        { label: 'Course List', link: courseList, plain: true },
        { label: 'Organize Modules', link: courseList, queryParams: { organize: certificateMatch[1] }, plain: true },
        { label: 'Certificate', link: null, plain: true },
      ];
    }

    if (/^\/admin-dashboard\/.*question-?bank/i.test(path)) {
      const courseId = this.findParam('courseId') ?? params.get('courseId');
      return [
        { label: 'Course List', link: courseList, plain: true },
        {
          label: 'Organize Modules',
          link: courseList,
          queryParams: courseId ? { organize: courseId } : undefined,
          plain: true,
        },
        { label: 'Question Bank', link: null, plain: true },
      ];
    }

    if (/^\/admin-dashboard\/role\/?$/.test(path)) {
      const step = this.rolePageState.step();
      const crumbs: Breadcrumb[] = [
        {
          label: 'Role List',
          link: null,
          action: step ? () => this.rolePageState.backToList() : undefined,
          plain: true,
        },
      ];
      if (step === 'permission') crumbs.push({ label: 'Permission', link: null, plain: true });
      if (step === 'assign') crumbs.push({ label: 'Assign List', link: null, plain: true });
      return crumbs;
    }

    if (/^\/admin-dashboard\/edit-profile\/?$/.test(path)) {
      return [
        { label: 'Dashboard', link: homeLink, plain: true },
        { label: 'Edit Profile', link: null, plain: true },
      ];
    }

    if (/^\/admin-dashboard\/my-certificate\/?$/.test(path)) {
      return [
        { label: 'Dashboard', link: homeLink, plain: true },
        { label: 'Profile', link: null, plain: true },
        { label: 'My Certificate', link: null, plain: true },
      ];
    }

    if (/^\/admin-dashboard\/purchase-history\/?$/.test(path)) {
      return [
        { label: 'Dashboard', link: homeLink, plain: true },
        { label: 'Purchase History', link: null, plain: true },
      ];
    }

    if (/^\/admin-dashboard\/change-password\/?$/.test(path)) {
      return [
        { label: 'Dashboard', link: homeLink, plain: true },
        { label: 'Change Password', link: null, plain: true },
      ];
    }

    if (/^\/admin-dashboard\/settings\/?$/.test(path)) {
      return [
        { label: 'Dashboard', link: homeLink, plain: true },
        { label: 'Settings', link: null, plain: true },
      ];
    }

    return [];
  });

  /** Finds a route param anywhere in the activated route tree, falling back to the query string. */
  private findParam(name: string): string | null {
    const root = this.router.routerState.snapshot.root;
    let route: ActivatedRouteSnapshot | null = root;
    while (route) {
      const value = route.paramMap.get(name);
      if (value) return value;
      route = route.firstChild;
    }
    return root.queryParamMap.get(name);
  }

  // ---------- header: account dropdown ----------
  readonly accountMenuOpen = signal(false);
  private readonly accountMenu = viewChild<ElementRef<HTMLElement>>('accountMenu');

  @HostListener('document:click', ['$event'])
  closeAccountMenu(event: MouseEvent): void {
    const path = event.composedPath();
    const clickedOutside = (ref: ElementRef<HTMLElement> | undefined): boolean =>
      !!ref && !path.includes(ref.nativeElement);

    if (this.accountMenuOpen() && clickedOutside(this.accountMenu())) {
      this.accountMenuOpen.set(false);
    }
    if (this.openPanel() === 'notifications' && clickedOutside(this.notificationMenu())) {
      this.openPanel.set(null);
    }
    if (this.searchOpen() && clickedOutside(this.searchBox())) {
      this.searchOpen.set(false);
    }
  }

  @HostListener('document:keydown.escape')
  closeHeaderPopups(): void {
    this.accountMenuOpen.set(false);
    this.openPanel.set(null);
    this.searchOpen.set(false);
  }

  logout(): void {
    this.auth.logout();
    void this.router.navigate(['/auth']);
  }

  // ---------- header: notifications panel ----------
  private readonly notificationMenu = viewChild<ElementRef<HTMLElement>>('notificationMenu');

  readonly openPanel = signal<'notifications' | null>(null);

  // TODO: fill from the API once a notifications endpoint exists (newest first).
  readonly notifications = signal<HeaderNotification[]>([]);
  readonly showAllNotifications = signal(false);
  readonly visibleNotifications = computed(() =>
    this.showAllNotifications() ? this.notifications() : this.notifications().slice(0, 5),
  );
  readonly unreadNotifications = computed(() => this.notifications().filter((n) => !n.read).length);

  openNotifications(): void {
    this.showAllNotifications.set(false);
    this.openPanel.update((panel) => (panel === 'notifications' ? null : 'notifications'));
  }

  // ---------- header: messages panel ----------

  readonly forumsOpen = signal(false);

  openMessages(): void {
    this.openPanel.set(null);
    this.forumsOpen.set(true);
  }

  openSettings(): void {
    // TODO: navigate to account/organization settings once that route exists.
  }

  // ---------- header: search ----------
  private readonly searchBox = viewChild<ElementRef<HTMLElement>>('searchBox');
  readonly searchTerm = signal('');
  readonly searchOpen = signal(false);

  private readonly searchItems = computed<SearchResult[]>(() => {
    const menus: SearchResult[] = this.menuItems().map((item) => ({
      label: item.label,
      link: item.route,
      keywords: `${item.label} ${item.title} ${item.activeRoutes?.join(' ') ?? ''}`,
    }));

    const page = (label: string, path: string): SearchResult => ({
      label,
      link: `${this.base()}/${path}`,
      keywords: label,
    });

    const account = [
      page('Edit Profile', 'edit-profile'),
      page('Settings', 'settings'),
      page('Change Password', 'change-password'),
    ];
    if (this.isLearner()) {
      account.push(page('My Certificate', 'my-certificate'), page('Purchase History', 'purchase-history'));
    }

    return [...menus, ...account];
  });

  readonly searchResults = computed(() => {
    const term = this.searchTerm().trim().toLowerCase();
    if (!term) return [];
    return this.searchItems().filter((item) => item.keywords.toLowerCase().includes(term));
  });

  onSearchInput(term: string): void {
    this.searchTerm.set(term);
    this.searchOpen.set(!!term.trim());
  }

  /** Enter key: open the first matching result. */
  onGlobalSearch(term: string): void {
    this.onSearchInput(term);
    const first = this.searchResults()[0];
    if (!first) return;
    const commands = Array.isArray(first.link) ? first.link : [first.link];
    void this.router.navigate(commands, { relativeTo: this.activatedRoute });
    this.clearSearch();
  }

  clearSearch(): void {
    this.searchTerm.set('');
    this.searchOpen.set(false);
  }
}
