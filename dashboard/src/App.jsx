import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
import { classifyRunClientResponse } from './api/runClient.js';
import { requestJson, getAuthToken, clearStoredAuth } from './api/client.js';
import { createQueryRequestGate, requestCurrentQueryRefresh, resolveQueryState } from './api/queryState.js';
import {
  format,
  parseISO,
  startOfMonth,
  endOfMonth,
  startOfWeek,
  endOfWeek,
  eachDayOfInterval,
  isSameMonth,
  isSameDay,
  addMonths,
  subMonths,
  subDays,
  startOfYear,
  endOfYear
} from 'date-fns';
import {
  CheckCircle2,
  Calendar,
  X,
  Play,
  RefreshCw,
  AlertTriangle,
  ExternalLink,
  LogOut,
  Zap,
  ChevronRight,
  ChevronLeft,
  ChevronDown,
  AlertOctagon,
  ArrowRight,
  Trash2,
  Eye,
  ZoomIn,
  ZoomOut,
  Globe,
  Archive
} from 'lucide-react';
import GraphsModal from './features/analytics/GraphsModal.jsx';
import StatsCards from './features/overview/StatsCards.jsx';
import ClientTable from './features/clients/ClientTable.jsx';
import ErrorsView from './features/errors/ErrorsView.jsx';
import LogsView from './features/logs/LogsView.jsx';
import { refreshLogs } from './features/logs/refreshLogs.js';

const EMPTY_STATS = {
  totals: {
    active_clients: 0,
    clients_with_completed: 0,
    total_completed: 0,
    completed_zoho_skipped: 0,
    properly_completed: 0,
    total_failed: 0
  },
  clients: []
};

function App() {
  // Authentication State
  const [isAuthenticated, setIsAuthenticated] = useState(() => {
    return Boolean(localStorage.getItem('applywizz_token'));
  });
  const [loginUser, setLoginUser] = useState('');
  const [loginPass, setLoginPass] = useState('');
  const [loginError, setLoginError] = useState('');
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  // Maintenance Dropdown State
  const [isMaintenanceOpen, setIsMaintenanceOpen] = useState(false);

  // Supported Timezones (Default: IST)
  const TIMEZONE_OPTIONS = [
    { key: 'IST', label: 'India (UTC+5:30)', iana: 'Asia/Kolkata' },
    { key: 'UTC', label: 'UTC (+00:00)', iana: 'UTC' },
    { key: 'EST', label: 'US Eastern (-04:00)', iana: 'America/New_York' },
    { key: 'CST', label: 'US Central (-05:00)', iana: 'America/Chicago' },
    { key: 'PST', label: 'US Pacific (-07:00)', iana: 'America/Los_Angeles' },
  ];
  const TZ_IANA_MAP = {
    IST: 'Asia/Kolkata',
    UTC: 'UTC',
    EST: 'America/New_York',
    CST: 'America/Chicago',
    PST: 'America/Los_Angeles'
  };

  const getTodayInTz = (tzKey) => {
    const iana = TZ_IANA_MAP[tzKey] || 'Asia/Kolkata';
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: iana,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).format(new Date());
    } catch {
      return format(new Date(), 'yyyy-MM-dd');
    }
  };

  const [selectedTz, setSelectedTz] = useState(() => {
    return localStorage.getItem('applywizz_tz') || 'IST';
  });
  const [isTzDropdownOpen, setIsTzDropdownOpen] = useState(false);

  // Date State (Defaults to Today in chosen timezone)
  const [fromDate, setFromDate] = useState(() => getTodayInTz(localStorage.getItem('applywizz_tz') || 'IST'));
  const [toDate, setToDate] = useState(() => getTodayInTz(localStorage.getItem('applywizz_tz') || 'IST'));

  // Date Picker Modal Popover State
  const [isDatePickerOpen, setIsDatePickerOpen] = useState(false);
  const [tempFromDate, setTempFromDate] = useState(() => getTodayInTz(localStorage.getItem('applywizz_tz') || 'IST'));
  const [tempToDate, setTempToDate] = useState(() => getTodayInTz(localStorage.getItem('applywizz_tz') || 'IST'));
  const [calendarMonth, setCalendarMonth] = useState(() => new Date());
  const [selectingEnd, setSelectingEnd] = useState(false);

  // View Mode: 'date' (default) | 'run'
  const [viewMode, setViewMode] = useState('date');
  const [runsList, setRunsList] = useState([]);
  const [selectedRunId, setSelectedRunId] = useState('');
  const [isRunDropdownOpen, setIsRunDropdownOpen] = useState(false);
  const [loadingRuns, setLoadingRuns] = useState(false);

  const selectedRunObj = useMemo(() => {
    return runsList.find(r => r.run_id === selectedRunId) || runsList[0] || null;
  }, [runsList, selectedRunId]);

  // Navigation & View State
  const [activeSection, setActiveSection] = useState('all-stats'); // 'all-stats' | 'errors' | 'logs' | 'graphs'

  // Stats & Client Data
  const [stats, setStats] = useState(EMPTY_STATS);
  const [loadingStats, setLoadingStats] = useState(true);
  const [statsError, setStatsError] = useState('');
  const [statsResultQueryKey, setStatsResultQueryKey] = useState('');
  const statsQueryKey = JSON.stringify([selectedTz, viewMode, selectedRunId, fromDate, toDate]);
  const [statsRequestGate] = useState(() => createQueryRequestGate());
  const fetchStatsRef = useRef(null);
  const statsQueryState = resolveQueryState({
    queryKey: statsQueryKey,
    resultKey: statsResultQueryKey,
    data: stats,
    error: statsError,
    loading: loadingStats
  });
  const currentStats = statsQueryState.status === 'ready' ? statsQueryState.data : EMPTY_STATS;

  // Errors State
  const [errors, setErrors] = useState([]);
  const [loadingErrors, setLoadingErrors] = useState(false);
  const [errorsError, setErrorsError] = useState('');
  const [errorsResultQueryKey, setErrorsResultQueryKey] = useState('');
  const errorsQueryKey = JSON.stringify([selectedTz, viewMode, selectedRunId, fromDate, toDate]);
  const errorsRequestIdRef = useRef(0);
  const errorsQueryState = resolveQueryState({
    queryKey: errorsQueryKey,
    resultKey: errorsResultQueryKey,
    data: errors,
    error: errorsError,
    loading: loadingErrors
  });
  const currentErrors = errorsQueryState.status === 'ready' ? errorsQueryState.data : [];

  // Live Logs State
  const [logs, setLogs] = useState([]);
  const [logsError, setLogsError] = useState('');
  const [logFilter, setLogFilter] = useState('');
  const [autoScrollLogs, setAutoScrollLogs] = useState(true);
  const logsEndRef = useRef(null);

  // Modal / Selected Client State
  const [selectedClient, setSelectedClient] = useState(null); // { applywizz_id, company_email }
  const [clientJobs, setClientJobs] = useState([]);
  const [loadingJobs, setLoadingJobs] = useState(false);
  const clientJobsRequestIdRef = useRef(0);
  const [clientFilter, setClientFilter] = useState('all'); // 'all' | 'completed' | 'zoho_skipped' | 'clean' | 'failed'
  const [previewScreenshot, setPreviewScreenshot] = useState(null); // { id, name, company, time, url, loading, error }
  const [screenshotZoomed, setScreenshotZoomed] = useState(false);
  const screenshotBlobUrlRef = useRef(null);
  const screenshotRequestIdRef = useRef(0);

  const revokeScreenshotBlobUrl = () => {
    if (screenshotBlobUrlRef.current) {
      URL.revokeObjectURL(screenshotBlobUrlRef.current);
      screenshotBlobUrlRef.current = null;
    }
  };

  const closePreviewScreenshot = useCallback(() => {
    screenshotRequestIdRef.current += 1;
    revokeScreenshotBlobUrl();
    setPreviewScreenshot(null);
    setScreenshotZoomed(false);
  }, []);

  useEffect(() => () => revokeScreenshotBlobUrl(), []);

  useEffect(() => {
    if (!previewScreenshot) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        closePreviewScreenshot();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [previewScreenshot, closePreviewScreenshot]);

  // Per-Client Purge State
  const [clientToPurge, setClientToPurge] = useState(null);
  const [isPurgingClient, setIsPurgingClient] = useState(false);
  const [purgeToast, setPurgeToast] = useState(null);

  // Per-Client Credentials Popover State
  const [openCredentialPopoverId, setOpenCredentialPopoverId] = useState(null);
  const [credSelectedType, setCredSelectedType] = useState('company');
  const [credCustomEmail, setCredCustomEmail] = useState('');
  const [credUseDefaultPass, setCredUseDefaultPass] = useState(true);
  const [credCustomPass, setCredCustomPass] = useState('');
  const [credShowPass, setCredShowPass] = useState(false);
  const [isSavingCreds, setIsSavingCreds] = useState(false);
  const [saveCredsError, setSaveCredsError] = useState('');
  const [credToast, setCredToast] = useState(null);
  const credPopoverRef = useRef(null);

  // Close credential popover when clicking outside or pressing Escape
  useEffect(() => {
    if (!openCredentialPopoverId) return;
    const handleClickOutside = (e) => {
      if (credPopoverRef.current && !credPopoverRef.current.contains(e.target)) {
        setOpenCredentialPopoverId(null);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setOpenCredentialPopoverId(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [openCredentialPopoverId]);

  const handleOpenCredentialPopover = (client) => {
    if (openCredentialPopoverId === client.applywizz_id) {
      setOpenCredentialPopoverId(null);
      return;
    }
    setOpenCredentialPopoverId(client.applywizz_id);
    setCredSelectedType(client.email_type || 'company');
    setCredCustomEmail(client.email_type === 'custom' ? (client.active_email || '') : '');
    setCredUseDefaultPass(!client.has_custom_password);
    setCredCustomPass('');
    setCredShowPass(false);
    setSaveCredsError('');
  };

  const handleSaveCredentials = async (client) => {
    setIsSavingCreds(true);
    setSaveCredsError('');
    try {
      let chosenEmail = client.company_email;
      if (credSelectedType === 'personal') {
        chosenEmail = client.personal_email;
      } else if (credSelectedType === 'custom') {
        chosenEmail = credCustomEmail.trim();
        if (!chosenEmail || !chosenEmail.includes('@')) {
          setSaveCredsError('Please enter a valid custom email address.');
          setIsSavingCreds(false);
          return;
        }
      }

      if (!chosenEmail) {
        setSaveCredsError('No valid email address available for this selection.');
        setIsSavingCreds(false);
        return;
      }

      if (!credUseDefaultPass && !credCustomPass.trim()) {
        setSaveCredsError('Please enter a custom password or check "Use Default Password".');
        setIsSavingCreds(false);
        return;
      }

      const data = await requestJson('/api/client-credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          applywizz_id: client.applywizz_id,
          selected_email: chosenEmail,
          email_type: credSelectedType,
          dice_password: credUseDefaultPass ? null : credCustomPass.trim()
        })
      });

      if (!data.success) {
        throw new Error(data.error || 'Failed to update credentials.');
      }

      // Update local client in stats.clients state directly
      setStats(prev => ({
        ...prev,
        clients: prev.clients.map(c => {
          if (c.applywizz_id === client.applywizz_id) {
            return {
              ...c,
              active_email: chosenEmail,
              email_type: credSelectedType,
              has_custom_password: !credUseDefaultPass,
              zoho_connected: data.client?.zoho_connected ?? c.zoho_connected
            };
          }
          return c;
        })
      }));

      setOpenCredentialPopoverId(null);
      setCredToast({
        type: 'success',
        message: `Credentials updated for ${client.applywizz_id}. Live queue synchronized!`
      });
      setTimeout(() => setCredToast(null), 4000);
    } catch (err) {
      setSaveCredsError(err.message);
    } finally {
      setIsSavingCreds(false);
    }
  };

  const handleResetCredentials = async (client) => {
    setIsSavingCreds(true);
    setSaveCredsError('');
    try {
      const data = await requestJson(`/api/client-credentials/${client.applywizz_id}`, {
        method: 'DELETE'
      });
      if (!data.success) {
        throw new Error(data.error || 'Failed to reset credentials.');
      }

      setStats(prev => ({
        ...prev,
        clients: prev.clients.map(c => {
          if (c.applywizz_id === client.applywizz_id) {
            return {
              ...c,
              active_email: c.company_email,
              email_type: 'company',
              has_custom_password: false,
              zoho_connected: data.client?.zoho_connected ?? c.zoho_connected
            };
          }
          return c;
        })
      }));

      setOpenCredentialPopoverId(null);
      setCredToast({
        type: 'success',
        message: `Reset credentials for ${client.applywizz_id} to default.`
      });
      setTimeout(() => setCredToast(null), 4000);
    } catch (err) {
      setSaveCredsError(err.message);
    } finally {
      setIsSavingCreds(false);
    }
  };

  // Per-Client Run State
  const [runningClients, setRunningClients] = useState({});
  const [clientToExtendRun, setClientToExtendRun] = useState(null);

  // Blacklisted Clients State
  const [blacklistedList, setBlacklistedList] = useState([]);
  const [loadingBlacklist, setLoadingBlacklist] = useState(false);
  const [actionInProgress, setActionInProgress] = useState({});

  // Failed Applications Filter ('all', 'app_error', 'preflight')
  const [errorFilter, setErrorFilter] = useState('all');

  // Action Loading States
  const [isTriggering, setIsTriggering] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);

  // --- AUTHENTICATION ---
  const handleLogin = async (e) => {
    e.preventDefault();
    setLoginError('');
    setIsLoggingIn(true);
    try {
      const data = await requestJson('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: loginUser, password: loginPass })
      });
      if (data.success && data.token) {
        localStorage.setItem('applywizz_token', data.token);
        localStorage.setItem('applywizz_auth', 'true');
        setIsAuthenticated(true);
      } else {
        setLoginError(data.error || 'Invalid credentials');
      }
    } catch (err) {
      setLoginError(err.status ? err.message : 'Server unreachable. Please check network.');
    }
    setIsLoggingIn(false);
  };

  const handleLogout = useCallback(() => {
    localStorage.removeItem('applywizz_token');
    localStorage.removeItem('applywizz_auth');
    setIsAuthenticated(false);
  }, []);

  const openPreviewScreenshot = async (job) => {
    const requestId = ++screenshotRequestIdRef.current;
    revokeScreenshotBlobUrl();
    setScreenshotZoomed(false);
    setPreviewScreenshot({
      id: job.id,
      name: job.name,
      company: job.company,
      time: job.time,
      url: null,
      loading: true,
      error: null
    });
    try {
      const token = getAuthToken();
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      const response = await fetch(`/api/screenshot/${job.id}`, { headers });
      if (response.status === 401) {
        clearStoredAuth();
        closePreviewScreenshot();
        handleLogout();
        return;
      }
      if (!response.ok) {
        throw new Error(`Failed to load screenshot (${response.status})`);
      }
      const blob = await response.blob();
      if (screenshotRequestIdRef.current !== requestId) {
        return;
      }
      const blobUrl = URL.createObjectURL(blob);
      screenshotBlobUrlRef.current = blobUrl;
      setPreviewScreenshot(prev => (prev && prev.id === job.id
        ? { ...prev, url: blobUrl, loading: false, error: null }
        : prev));
    } catch (err) {
      if (screenshotRequestIdRef.current !== requestId) return;
      setPreviewScreenshot(prev => (prev && prev.id === job.id
        ? { ...prev, loading: false, error: err.message || 'Failed to load screenshot' }
        : prev));
    }
  };

  useEffect(() => {
    const onUnauthorized = () => handleLogout();
    window.addEventListener('applywizz:unauthorized', onUnauthorized);
    return () => window.removeEventListener('applywizz:unauthorized', onUnauthorized);
  }, [handleLogout]);

  // --- DATA FETCHING ---
  const formatInTz = (isoDate, tzKey = selectedTz, formatType = 'datetime') => {
    if (!isoDate) return '-';
    try {
      const d = new Date(isoDate);
      if (isNaN(d.getTime())) return '-';
      const timeZone = TZ_IANA_MAP[tzKey] || 'Asia/Kolkata';

      if (formatType === 'time-only') {
        return new Intl.DateTimeFormat('en-US', {
          timeZone,
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: false
        }).format(d);
      }

      if (formatType === 'datetime-short') {
        const monthDay = new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' }).format(d);
        const time = new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
        return `${monthDay}, ${time}`;
      }

      if (formatType === 'datetime-seconds') {
        const monthDay = new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' }).format(d);
        const time = new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(d);
        return `${monthDay}, ${time}`;
      }

      if (formatType === 'full') {
        const datePart = new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric', year: 'numeric' }).format(d);
        const timePart = new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
        return `${datePart} ${timePart} ${tzKey}`;
      }

      return new Intl.DateTimeFormat('en-US', { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(d);
    } catch {
      return isoDate;
    }
  };

  const handleTimezoneChange = (newTz) => {
    const oldTz = selectedTz;
    setSelectedTz(newTz);
    localStorage.setItem('applywizz_tz', newTz);
    setIsTzDropdownOpen(false);

    // If current filter is "Today" (from and to equal today in old timezone), slide to today in new timezone
    const oldToday = getTodayInTz(oldTz);
    const newToday = getTodayInTz(newTz);
    if (fromDate === oldToday && toDate === oldToday) {
      setFromDate(newToday);
      setToDate(newToday);
      setTempFromDate(newToday);
      setTempToDate(newToday);
    }
  };

  const fetchRuns = useCallback(async () => {
    setLoadingRuns(true);
    try {
      const data = await requestJson('/api/runs');
      if (Array.isArray(data) && data.length > 0) {
        setRunsList(data);
        setSelectedRunId(prev => prev || data[0].run_id);
      }
    } catch (e) {
      console.error('Error fetching runs:', e);
    }
    setLoadingRuns(false);
  }, []);

  const fetchStats = useCallback(async () => {
    const queryKey = statsQueryKey;
    const request = statsRequestGate.begin(queryKey);
    setLoadingStats(true);
    setStatsError('');
    let url = `/api/stats?tz=${encodeURIComponent(selectedTz)}`;
    if (viewMode === 'run' && selectedRunId) {
      url += `&run_id=${encodeURIComponent(selectedRunId)}`;
    } else if (fromDate && toDate) {
      url += `&from=${fromDate}&to=${toDate} 23:59:59`;
    }
    try {
      const data = await requestJson(url);
      if (!statsRequestGate.isCurrent(request)) return;
      setStats({
        totals: data.totals || {
          active_clients: 0,
          clients_with_completed: 0,
          total_completed: 0,
          completed_zoho_skipped: 0,
          properly_completed: 0,
          total_failed: 0
        },
        clients: Array.isArray(data.clients) ? data.clients : []
      });
      setStatsResultQueryKey(queryKey);
    } catch (e) {
      if (!statsRequestGate.isCurrent(request)) return;
      console.error('Error fetching stats:', e);
      setStats(EMPTY_STATS);
      setStatsError(e.message || 'Unable to load overview statistics.');
      setStatsResultQueryKey(queryKey);
    } finally {
      if (statsRequestGate.isCurrent(request)) {
        setLoadingStats(false);
      }
    }
  }, [fromDate, selectedRunId, selectedTz, statsQueryKey, statsRequestGate, toDate, viewMode]);

  useLayoutEffect(() => {
    statsRequestGate.setQueryKey(statsQueryKey);
    fetchStatsRef.current = fetchStats;
  }, [fetchStats, statsQueryKey, statsRequestGate]);

  const refreshCurrentStats = () => {
    requestCurrentQueryRefresh(statsRequestGate, queryKey => {
      if (statsRequestGate.isQueryCurrent(queryKey)) fetchStatsRef.current?.();
    });
  };

  const fetchErrors = useCallback(async () => {
    const queryKey = JSON.stringify([selectedTz, viewMode, selectedRunId, fromDate, toDate]);
    const requestId = ++errorsRequestIdRef.current;
    setLoadingErrors(true);
    setErrorsError('');
    setErrors([]);
    let url = `/api/errors?tz=${encodeURIComponent(selectedTz)}`;
    if (viewMode === 'run' && selectedRunId) {
      url += `&run_id=${encodeURIComponent(selectedRunId)}`;
    } else if (fromDate && toDate) {
      url += `&from=${fromDate}&to=${toDate} 23:59:59`;
    }
    try {
      const data = await requestJson(url);
      if (requestId !== errorsRequestIdRef.current) return;
      setErrors(Array.isArray(data) ? data : []);
      setErrorsResultQueryKey(queryKey);
    } catch (e) {
      if (requestId !== errorsRequestIdRef.current) return;
      console.error('Error fetching errors:', e);
      setErrorsError(e.message || 'Unable to load failed applications.');
      setErrorsResultQueryKey(queryKey);
    } finally {
      if (requestId === errorsRequestIdRef.current) {
        setLoadingErrors(false);
      }
    }
  }, [fromDate, selectedRunId, selectedTz, toDate, viewMode]);

  const fetchLogs = useCallback(() => refreshLogs(() => requestJson('/api/logs'), {
    setLogs,
    setError: setLogsError
  }), []);

  const fetchBlacklistedClients = useCallback(async () => {
    setLoadingBlacklist(true);
    try {
      const data = await requestJson('/api/blacklisted-clients');
      setBlacklistedList(Array.isArray(data) ? data : []);
    } catch (err) {
      console.error('Error fetching blacklisted clients:', err);
    }
    setLoadingBlacklist(false);
  }, []);

  const formatFriendly = (isoStr) => {
    if (!isoStr) return '';
    try {
      return format(parseISO(isoStr), 'MMM. do yyyy');
    } catch {
      return isoStr;
    }
  };

  const openDatePicker = () => {
    setTempFromDate(fromDate);
    setTempToDate(toDate);
    try {
      setCalendarMonth(parseISO(fromDate));
    } catch {
      setCalendarMonth(new Date());
    }
    setSelectingEnd(false);
    setIsDatePickerOpen(true);
  };

  const handleApplyDates = () => {
    setFromDate(tempFromDate);
    setToDate(tempToDate);
    setIsDatePickerOpen(false);
  };

  const loadClientJobs = useCallback(async (client) => {
    if (!client) return;
    const requestId = ++clientJobsRequestIdRef.current;
    setClientJobs([]);
    setLoadingJobs(true);
    let url = `/api/jobs/${encodeURIComponent(client.applywizz_id)}?tz=${encodeURIComponent(selectedTz)}`;
    if (viewMode === 'run' && selectedRunId) {
      url += `&run_id=${encodeURIComponent(selectedRunId)}`;
    } else if (fromDate && toDate) {
      url += `&from=${fromDate}&to=${toDate} 23:59:59`;
    }
    try {
      const data = await requestJson(url);
      if (requestId !== clientJobsRequestIdRef.current) return;
      setClientJobs(Array.isArray(data) ? data : []);
    } catch (e) {
      if (requestId !== clientJobsRequestIdRef.current) return;
      console.error('Error loading client jobs:', e);
    } finally {
      if (requestId === clientJobsRequestIdRef.current) {
        setLoadingJobs(false);
      }
    }
  }, [fromDate, selectedRunId, selectedTz, toDate, viewMode]);

  const openClientModal = (client) => {
    setSelectedClient(client);
    setClientFilter('all');
  };

  const closeClientModal = () => {
    clientJobsRequestIdRef.current += 1;
    setSelectedClient(null);
  };

  const handleConfirmPurge = async () => {
    if (!clientToPurge) return;
    setIsPurgingClient(true);
    try {
      const data = await requestJson('/api/purge-client', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ applywizz_id: clientToPurge.applywizz_id })
      });
      if (data.success) {
        setPurgeToast({
          type: 'success',
          message: `Purged ${clientToPurge.applywizz_id}: ${data.total_cleared} job(s) removed (${data.cleared_backlog} backlog, ${data.cleared_queue} queued).`
        });
        setClientToPurge(null);
        refreshCurrentStats();
      } else {
        setPurgeToast({
          type: 'error',
          message: data.error || 'Failed to purge client'
        });
      }
    } catch (err) {
      setPurgeToast({
        type: 'error',
        message: err.message || 'Network error while purging client'
      });
    } finally {
      setIsPurgingClient(false);
      setTimeout(() => setPurgeToast(null), 5000);
    }
  };

  const handleClientRunClick = (client) => {
    executeRunClient(client, false);
  };

  const executeRunClient = async (client, extendCap) => {
    const applywizz_id = client.applywizz_id;
    setRunningClients(prev => ({ ...prev, [applywizz_id]: true }));
    setClientToExtendRun(null);
    try {
      let data;
      let status = 200;
      try {
        data = await requestJson('/api/run-client', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ applywizz_id, extend_cap: extendCap })
        });
      } catch (error) {
        if (!error.status) throw error;
        status = error.status;
        data = error.data;
      }
      const result = classifyRunClientResponse(status, data);
      if (result.kind === 'confirm-cap') {
        setClientToExtendRun({ ...client, completed_count: result.completedCount });
      } else if (result.kind === 'success') {
        setPurgeToast({
          type: 'success',
          message: result.message || `Loaded ${data.count} jobs for ${applywizz_id}!`
        });
        refreshCurrentStats();
      } else {
        setPurgeToast({
          type: 'error',
          message: result.message || 'Failed to trigger client run'
        });
      }
    } catch (err) {
      setPurgeToast({
        type: 'error',
        message: err.message || 'Network error triggering run'
      });
    } finally {
      setRunningClients(prev => ({ ...prev, [applywizz_id]: false }));
      setTimeout(() => setPurgeToast(null), 5000);
    }
  };

  const handleBlacklistClient = async (applywizzId) => {
    if (!window.confirm(`Blacklist client ${applywizzId}?\n\nThis will remove them from the active list, cancel any queued jobs, and prevent future automated applications until restored.`)) {
      return;
    }
    setActionInProgress(prev => ({ ...prev, [applywizzId]: true }));
    try {
      const data = await requestJson('/api/blacklisted-clients', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ applywizz_id: applywizzId })
      });
      if (data.success) {
        setPurgeToast({
          type: 'success',
          message: `Client ${applywizzId} blacklisted and moved to Blacklisted Clients list.`
        });
        fetchBlacklistedClients();
        refreshCurrentStats();
      } else {
        setPurgeToast({
          type: 'error',
          message: data.error || 'Failed to blacklist client.'
        });
      }
    } catch (err) {
      setPurgeToast({
        type: 'error',
        message: err.message || 'Network error while blacklisting client.'
      });
    } finally {
      setActionInProgress(prev => ({ ...prev, [applywizzId]: false }));
      setTimeout(() => setPurgeToast(null), 5000);
    }
  };

  const handleRestoreClient = async (applywizzId) => {
    setActionInProgress(prev => ({ ...prev, [applywizzId]: true }));
    try {
      const data = await requestJson(`/api/blacklisted-clients/${encodeURIComponent(applywizzId)}`, {
        method: 'DELETE'
      });
      if (data.success) {
        setPurgeToast({
          type: 'success',
          message: `Client ${applywizzId} restored! Added back to active client list.`
        });
        fetchBlacklistedClients();
        refreshCurrentStats();
      } else {
        setPurgeToast({
          type: 'error',
          message: data.error || 'Failed to restore client.'
        });
      }
    } catch (err) {
      setPurgeToast({
        type: 'error',
        message: err.message || 'Network error while restoring client.'
      });
    } finally {
      setActionInProgress(prev => ({ ...prev, [applywizzId]: false }));
      setTimeout(() => setPurgeToast(null), 5000);
    }
  };

  // --- ACTIONS ---
  const syncClients = async () => {
    if (!window.confirm("Sync all active clients from the API?")) return;
    setIsSyncing(true);
    try {
      await requestJson('/api/sync-clients', { method: 'POST' });
      alert('Client Sync initiated! Watch the Live Logs for progress.');
      refreshCurrentStats();
    } catch (e) {
      alert(e.message || 'Network error during client sync.');
    }
    setIsSyncing(false);
  };

  const purgeQueue = async () => {
    if (!window.confirm("PURGE QUEUE: Instantly clear all active and pending jobs from memory?")) return;
    try {
      const data = await requestJson('/api/purge-queue', { method: 'POST' });
      alert(`Success: ${data.message} (${data.cleared} items cleared)`);
      refreshCurrentStats();
    } catch (err) {
      alert(err.message || 'Network error while purging queue.');
    }
  };

  const archiveOldJobs = async () => {
    try {
      const sumData = await requestJson('/api/archive-summary');
      const count = sumData.countOlderThan24h || 0;

      if (count === 0) {
        alert("ARCHIVE SCRAPED JOBS:\n\nThere are currently 0 scraped jobs older than 24 hours to archive.");
        return;
      }

      const confirmMsg = `ARCHIVE SCRAPED JOBS:\n\nFound ${count.toLocaleString()} scraped jobs older than 24 hours.\n\nDo you want to transfer these jobs to 'dice_archived_jobs' and delete them from 'dice_scraped_jobs'?\n\nThis will free up database space and keep table queries fast.`;
      if (!window.confirm(confirmMsg)) return;

      setIsArchiving(true);
      const data = await requestJson('/api/archive-scraped-jobs', { method: 'POST' });
      alert(`Archive Complete!\n\nSuccessfully moved ${data.archived_count?.toLocaleString() || count} jobs to dice_archived_jobs in ${data.duration_seconds || 'a few'}s.`);
      refreshCurrentStats();
    } catch (err) {
      alert(`Archive failed: ${err.message}`);
    } finally {
      setIsArchiving(false);
    }
  };

  const triggerAutomation = async () => {
    const action = window.prompt(
      "Choose automation run mode:\nType 'fresh' to load fresh jobs (the 10-job run cap still applies)\nType 'resume' to continue existing run",
      "fresh"
    );
    if (!action || (action !== 'fresh' && action !== 'resume')) return;

    setIsTriggering(true);
    try {
      await requestJson('/api/trigger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: action })
      });
      alert(`Automation started (${action.toUpperCase()})! Check Live Logs.`);
      refreshCurrentStats();
    } catch (e) {
      alert(e.message || 'Failed to trigger automation.');
    }
    setIsTriggering(false);
  };

  // Auto-scroll logs
  useEffect(() => {
    if (autoScrollLogs && logsEndRef.current && activeSection === 'logs') {
      logsEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [logs, autoScrollLogs, activeSection]);

  // Reactive data fetching
  useEffect(() => {
    if (!isAuthenticated) return;
    const loadDashboardData = async () => {
      await Promise.all([
        fetchRuns(),
        fetchStats(),
        fetchErrors(),
        fetchLogs(),
        fetchBlacklistedClients()
      ]);
    };
    loadDashboardData();
  }, [isAuthenticated, fetchRuns, fetchStats, fetchErrors, fetchLogs, fetchBlacklistedClients]);

  useEffect(() => {
    if (!isAuthenticated || activeSection !== 'logs') return;
    const pollLogs = async () => {
      await fetchLogs();
    };
    pollLogs();
    const interval = setInterval(fetchLogs, 4000);
    return () => clearInterval(interval);
  }, [isAuthenticated, activeSection, fetchLogs]);

  useEffect(() => {
    if (!selectedClient) return;
    const reloadClientJobs = async () => {
      await loadClientJobs(selectedClient);
    };
    reloadClientJobs();
  }, [selectedClient, loadClientJobs]);

  // Derived Client Modal Stats
  const clientCompleted = clientJobs.filter(j => j.status === 'Completed').length;
  const clientZohoSkipped = clientJobs.filter(j =>
    j.status === 'Completed' && (j.reason?.toLowerCase().includes('zoho') || (j.reason && j.reason.trim() !== ''))
  ).length;
  const clientCleanCompleted = clientJobs.filter(j =>
    j.status === 'Completed' && (!j.reason || j.reason.trim() === '')
  ).length;
  const clientPreflightFailed = clientJobs.filter(j => j.status === 'Failed' && j.reason === 'no_apply_button').length;
  const clientFailed = clientJobs.filter(j => j.status === 'Failed' && j.reason !== 'no_apply_button').length;

  const filteredClientJobs = clientJobs.filter(j => {
    if (clientFilter === 'completed') return j.status === 'Completed';
    if (clientFilter === 'zoho_skipped') {
      return j.status === 'Completed' && (j.reason?.toLowerCase().includes('zoho') || (j.reason && j.reason.trim() !== ''));
    }
    if (clientFilter === 'clean') {
      return j.status === 'Completed' && (!j.reason || j.reason.trim() === '');
    }
    if (clientFilter === 'preflight_failed') return j.status === 'Failed' && j.reason === 'no_apply_button';
    if (clientFilter === 'failed') return j.status === 'Failed' && j.reason !== 'no_apply_button';
    return true;
  });

  // Filtered errors
  const filteredErrors = currentErrors.filter(err => {
    if (errorFilter === 'preflight') return err.reason === 'no_apply_button';
    if (errorFilter === 'app_error') return err.reason !== 'no_apply_button';
    return true;
  });

  // Filtered live logs
  const filteredLogs = logs.filter(l => {
    if (!logFilter) return true;
    const q = logFilter.toLowerCase();
    return (l.applywizz_id && l.applywizz_id.toLowerCase().includes(q)) ||
      (l.message && l.message.toLowerCase().includes(q));
  });

  // --- RENDER LOGIN VIEW ---
  if (!isAuthenticated) {
    return (
      <div className="relative min-h-screen bg-zinc-950 flex items-center justify-center p-6 text-zinc-100 font-sans selection:bg-blue-600 selection:text-white overflow-hidden">

        {/* Responsive Background Images with gentle blur and high clarity */}
        <div className="absolute inset-0 pointer-events-none select-none overflow-hidden">
          {/* Desktop background for PC / medium-large displays */}
          <img
            src="/Logo_desktop.png"
            alt="Background"
            className="hidden md:block w-full h-full object-cover object-center filter blur-[2px] scale-105 opacity-85 transition-all"
          />
          {/* Mobile background for mobile devices */}
          <img
            src="/Logo_mobile.png"
            alt="Background"
            className="block md:hidden w-full h-full object-cover object-center filter blur-[2px] scale-105 opacity-85 transition-all"
          />
          {/* Subtle translucent dark tint for contrast */}
          <div className="absolute inset-0 bg-black/25" />
        </div>

        {/* Highly Translucent Frosted Glass Login Card */}
        <div className="relative z-10 w-full max-w-md">
          <div className="bg-black/30 backdrop-blur-md border border-white/15 rounded-3xl p-8 shadow-2xl shadow-black/50">

            {/* Header: Just 'Dice Login', no logo */}
            <div className="text-center mb-8">
              <h1 className="text-2xl font-bold tracking-tight text-white drop-shadow-md">Dice Login</h1>
            </div>

            {loginError && (
              <div className="mb-6 p-3 bg-red-500/20 border border-red-500/30 rounded-xl flex items-center gap-2 text-red-300 text-xs backdrop-blur-sm">
                <AlertOctagon className="w-4 h-4 shrink-0" />
                <span>{loginError}</span>
              </div>
            )}

            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-zinc-200 mb-1.5 drop-shadow-sm">Username</label>
                <input
                  type="text"
                  required
                  value={loginUser}
                  onChange={(e) => setLoginUser(e.target.value)}
                  placeholder="Enter username"
                  className="w-full px-3.5 py-2.5 bg-black/25 backdrop-blur-sm border border-white/15 rounded-xl text-sm text-zinc-100 placeholder-zinc-400 focus:outline-none focus:border-blue-400 focus:ring-1 focus:ring-blue-400 transition-all"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-200 mb-1.5 drop-shadow-sm">Password</label>
                <input
                  type="password"
                  required
                  value={loginPass}
                  onChange={(e) => setLoginPass(e.target.value)}
                  placeholder="••••••••••••"
                  className="w-full px-3.5 py-2.5 bg-black/25 backdrop-blur-sm border border-white/15 rounded-xl text-sm text-zinc-100 placeholder-zinc-400 focus:outline-none focus:border-blue-400 focus:ring-1 focus:ring-blue-400 transition-all"
                />
              </div>

              <button
                type="submit"
                disabled={isLoggingIn}
                className="w-full mt-2 py-2.5 bg-blue-600/90 hover:bg-blue-500 active:bg-blue-700 text-white text-sm font-semibold rounded-xl shadow-lg shadow-blue-600/35 transition-all flex items-center justify-center disabled:opacity-50"
              >
                {isLoggingIn ? 'Authenticating...' : 'Sign In'}
              </button>
            </form>

            <div className="mt-8 text-center border-t border-white/10 pt-4">
              <p className="text-[11px] text-zinc-300 drop-shadow-sm">Authorized personnel only &bull; Enterprise Session</p>
            </div>
          </div>
        </div>

      </div>
    );
  }

  // --- RENDER AUTHENTICATED DASHBOARD ---
  return (
    <div className="min-h-screen bg-[#09090b] text-zinc-100 font-sans selection:bg-blue-600 selection:text-white flex flex-col">

      {/* 1. FROSTED APPLE-STYLE TOP NAV BAR */}
      <header className="sticky top-0 z-30 bg-[#111216]/80 backdrop-blur-xl border-b border-white/[0.075] px-4 lg:px-6 py-2.5">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-4">

          {/* Left: Brand Logo + Live Window */}
          <div className="flex items-center gap-2.5">
            <img
              src="/apply_wizz_logo.jpeg"
              alt="ApplyWizz"
              className="h-8 w-auto rounded-lg object-contain border border-white/[0.1]"
            />
            <div>
              <div className="text-sm font-semibold tracking-tight text-zinc-100 leading-tight">Dice Automation</div>
              <div className="text-[11px] text-zinc-500 flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400/85 inline-block" />
                <span>5:00 PM &ndash; 2:00 AM IST</span>
              </div>
            </div>
          </div>

          {/* Center: Desktop Segmented Control */}
          <nav className="hidden lg:inline-flex items-center bg-white/[0.045] border border-white/[0.075] rounded-xl p-1 gap-0.5" aria-label="Workspace Sections">
            <button
              type="button"
              onClick={() => setActiveSection('all-stats')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${activeSection === 'all-stats'
                ? 'bg-[#252730] text-zinc-100 shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200'}`}
            >
              Clients
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('errors')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors inline-flex items-center gap-1.5 ${activeSection === 'errors'
                ? 'bg-[#252730] text-zinc-100 shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200'}`}
            >
              <span>Failed Apps</span>
              {(stats.totals.total_failed || 0) > 0 && (
                <span className="text-[11px] font-semibold text-rose-300">{stats.totals.total_failed}</span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('logs')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${activeSection === 'logs'
                ? 'bg-[#252730] text-zinc-100 shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200'}`}
            >
              Live Logs
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('graphs')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${activeSection === 'graphs'
                ? 'bg-[#252730] text-zinc-100 shadow-sm'
                : 'text-zinc-400 hover:text-zinc-200'}`}
            >
              Graphs
            </button>
          </nav>

          {/* Right: Timezone Selector & Logout */}
          <div className="flex items-center gap-2">
            <div className="relative">
              <button
                type="button"
                onClick={() => setIsTzDropdownOpen(!isTzDropdownOpen)}
                className="flex items-center gap-1.5 bg-white/[0.045] hover:bg-white/[0.09] border border-white/[0.075] rounded-xl px-2.5 py-1.5 text-xs text-zinc-200 transition-colors cursor-pointer"
                title="Select Display Timezone"
              >
                <Globe className="w-3.5 h-3.5 text-zinc-400" />
                <span className="font-semibold text-zinc-100">{selectedTz}</span>
                <ChevronDown className="w-3 h-3 text-zinc-400" />
              </button>

              {isTzDropdownOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setIsTzDropdownOpen(false)} />
                  <div className="absolute top-full right-0 mt-2 z-50 w-48 bg-[#181920] border border-white/[0.13] rounded-2xl p-1.5 shadow-2xl">
                    <div className="px-2.5 py-1 text-[10px] font-semibold text-zinc-400 uppercase tracking-wider border-b border-white/[0.075] mb-1">
                      Display Timezone
                    </div>
                    {TIMEZONE_OPTIONS.map(tz => (
                      <button
                        key={tz.key}
                        type="button"
                        onClick={() => handleTimezoneChange(tz.key)}
                        className={`w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-xs font-medium transition-colors ${selectedTz === tz.key
                          ? 'bg-[#252730] text-white font-semibold'
                          : 'text-zinc-300 hover:text-white hover:bg-white/[0.06]'
                          }`}
                      >
                        <div className="flex flex-col text-left">
                          <span className="font-bold">{tz.key}</span>
                          <span className="text-[10px] text-zinc-400">{tz.label}</span>
                        </div>
                        {selectedTz === tz.key && <CheckCircle2 className="w-3.5 h-3.5 text-blue-300 shrink-0 ml-1" />}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={handleLogout}
              className="px-2.5 py-1.5 bg-white/[0.045] hover:bg-white/[0.09] text-zinc-400 hover:text-zinc-100 rounded-xl text-xs font-medium flex items-center gap-1.5 transition-colors border border-white/[0.075]"
              title="Sign Out"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Logout</span>
            </button>
          </div>

        </div>
      </header>

      <div className="max-w-7xl w-full mx-auto px-4 lg:px-6 pt-5 pb-24 lg:pb-8 space-y-5 flex-1 flex flex-col">

        {/* 2. SECONDARY FILTER & ACTION TOOLBAR */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="inline-flex items-center bg-white/[0.045] border border-white/[0.075] rounded-xl p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('date')}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${viewMode === 'date'
                  ? 'bg-[#252730] text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'}`}
                title="Filter by Calendar Date Window"
              >
                <Calendar className="w-3.5 h-3.5" />
                <span>By Date</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setViewMode('run');
                  if (runsList.length === 0) fetchRuns();
                }}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${viewMode === 'run'
                  ? 'bg-[#252730] text-zinc-100'
                  : 'text-zinc-400 hover:text-zinc-200'}`}
                title="Filter by Specific Operational Run (5 PM - 2 AM)"
              >
                <Zap className="w-3.5 h-3.5" />
                <span>By Run</span>
              </button>
            </div>

            {viewMode === 'run' ? (
              <>
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setIsRunDropdownOpen(!isRunDropdownOpen)}
                    className="flex items-center gap-2 bg-white/[0.045] hover:bg-white/[0.09] border border-white/[0.075] rounded-xl px-3 py-1.5 text-xs text-zinc-200 transition-colors cursor-pointer"
                    title="Select Operational Run"
                  >
                    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${selectedRunObj?.status === 'running' ? 'bg-amber-400 animate-pulse' : 'bg-emerald-400/85'}`} />
                    <span className="font-medium max-w-[180px] truncate">
                      {selectedRunObj?.name || selectedRunId || 'Select Run'}
                    </span>
                    {selectedRunObj?.total_completed !== undefined && (
                      <span className="text-[10px] bg-white/[0.06] text-zinc-300 px-1.5 py-0.5 rounded font-mono">
                        {selectedRunObj.total_completed}
                      </span>
                    )}
                    <ChevronDown className="w-3.5 h-3.5 text-zinc-400" />
                  </button>

                  {isRunDropdownOpen && (
                    <>
                      <div className="fixed inset-0 z-40" onClick={() => setIsRunDropdownOpen(false)} />
                      <div className="absolute top-full left-0 mt-2 z-50 w-72 bg-[#181920] border border-white/[0.13] rounded-2xl p-1.5 shadow-2xl max-h-80 overflow-y-auto">
                        <div className="px-2.5 py-1 text-[10px] font-semibold text-zinc-400 uppercase tracking-wider border-b border-white/[0.075] mb-1 flex items-center justify-between">
                          <span>Select Operational Run</span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              fetchRuns();
                            }}
                            className="hover:text-blue-300 transition-colors p-0.5 cursor-pointer"
                            title="Refresh Runs List"
                          >
                            <RefreshCw className={`w-3 h-3 ${loadingRuns ? 'animate-spin text-blue-400' : ''}`} />
                          </button>
                        </div>
                        {loadingRuns ? (
                          <div className="p-3 text-xs text-zinc-500 text-center">Loading runs...</div>
                        ) : runsList.length === 0 ? (
                          <div className="p-3 text-xs text-zinc-500 text-center">No runs logged yet</div>
                        ) : (
                          runsList.map(run => (
                            <button
                              key={run.run_id}
                              type="button"
                              onClick={() => {
                                setSelectedRunId(run.run_id);
                                setIsRunDropdownOpen(false);
                              }}
                              className={`w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-xs transition-colors ${selectedRunId === run.run_id
                                ? 'bg-[#252730] text-white font-semibold'
                                : 'text-zinc-300 hover:text-white hover:bg-white/[0.06]'
                                }`}
                            >
                              <div className="flex flex-col text-left">
                                <div className="flex items-center gap-1.5">
                                  <span className={`w-1.5 h-1.5 rounded-full ${run.status === 'running' ? 'bg-amber-400 animate-pulse' : 'bg-emerald-400/85'}`} />
                                  <span className="font-semibold">{run.name}</span>
                                </div>
                                <span className="text-[10px] text-zinc-500 font-mono">{run.run_id}</span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <span className="text-[10px] bg-white/[0.06] px-1.5 py-0.5 rounded font-mono">
                                  {run.total_completed || 0}
                                </span>
                                {selectedRunId === run.run_id && <CheckCircle2 className="w-3.5 h-3.5 text-blue-300 shrink-0" />}
                              </div>
                            </button>
                          ))
                        )}
                      </div>
                    </>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    fetchRuns();
                    refreshCurrentStats();
                    fetchErrors();
                  }}
                  className="p-1.5 bg-white/[0.045] hover:bg-white/[0.09] border border-white/[0.075] rounded-xl text-xs text-zinc-300 hover:text-white transition-colors cursor-pointer"
                  title="Refresh Run Metrics"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingStats ? 'animate-spin text-blue-400' : 'text-zinc-400'}`} />
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={openDatePicker}
                className="flex items-center gap-2 bg-white/[0.045] hover:bg-white/[0.09] border border-white/[0.075] rounded-xl px-3 py-1.5 text-xs text-zinc-200 transition-colors cursor-pointer"
                title="Filter by Date Range"
              >
                <span className="font-medium">{formatFriendly(fromDate)}</span>
                <ArrowRight className="w-3 h-3 text-zinc-500" />
                <span className="font-medium">{formatFriendly(toDate)}</span>
                <Calendar className="w-3.5 h-3.5 text-zinc-400 ml-0.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={syncClients}
              disabled={isSyncing}
              className="px-3 py-1.5 bg-white/[0.045] hover:bg-white/[0.09] text-zinc-200 border border-white/[0.075] rounded-xl text-xs font-medium flex items-center gap-1.5 transition-colors disabled:opacity-50"
              title="Sync Clients from CRM"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin text-emerald-400' : 'text-zinc-400'}`} />
              <span>{isSyncing ? 'Syncing...' : 'Sync Clients'}</span>
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => setIsMaintenanceOpen(!isMaintenanceOpen)}
                className="px-3 py-1.5 bg-white/[0.045] hover:bg-white/[0.09] text-zinc-200 border border-white/[0.075] rounded-xl text-xs font-medium flex items-center gap-1.5 transition-colors"
              >
                <span>Maintenance</span>
                <ChevronDown className="w-3.5 h-3.5 text-zinc-400" />
              </button>

              {isMaintenanceOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setIsMaintenanceOpen(false)} />
                  <div className="absolute right-0 top-full mt-2 z-50 w-52 bg-[#181920] border border-white/[0.13] rounded-2xl p-1.5 shadow-2xl">
                    <button
                      type="button"
                      onClick={() => {
                        setIsMaintenanceOpen(false);
                        archiveOldJobs();
                      }}
                      disabled={isArchiving}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs text-zinc-200 hover:bg-white/[0.06] transition-colors disabled:opacity-50"
                    >
                      <Archive className={`w-3.5 h-3.5 text-amber-300/85 ${isArchiving ? 'animate-spin' : ''}`} />
                      <span>{isArchiving ? 'Archiving...' : 'Archive Old Jobs'}</span>
                    </button>
                    <div className="h-px bg-white/[0.075] my-1" />
                    <button
                      type="button"
                      onClick={() => {
                        setIsMaintenanceOpen(false);
                        purgeQueue();
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs text-rose-300 hover:bg-rose-500/10 transition-colors"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Purge Queue</span>
                    </button>
                  </div>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={triggerAutomation}
              disabled={isTriggering}
              className="px-3.5 py-1.5 bg-blue-500/15 hover:bg-blue-500/25 text-blue-200 border border-blue-500/35 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50"
              title="Start Automation Run"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>{isTriggering ? 'Starting...' : 'Run Automation'}</span>
            </button>
          </div>
        </div>

        <StatsCards
          stats={currentStats}
          loading={statsQueryState.status === 'loading'}
          error={statsQueryState.status === 'error' ? statsQueryState.error : ''}
          onSelectErrors={() => setActiveSection('errors')}
        />

        {/* 4. MAIN WORKSPACE */}
        <main className="w-full flex-1">
          {activeSection === 'all-stats' && <ClientTable
            clients={statsQueryState.data?.clients || []}
            loading={statsQueryState.status === 'loading'}
            error={statsQueryState.status === 'error' ? statsQueryState.error : ''}
            onRun={handleClientRunClick}
            onPurge={setClientToPurge}
            onOpen={openClientModal}
            onBlacklist={handleBlacklistClient}
            onCredential={handleOpenCredentialPopover}
            state={{ actionInProgress, blacklistedList, credCustomEmail, credCustomPass, credPopoverRef, credSelectedType, credShowPass, credUseDefaultPass, fetchBlacklistedClients, formatInTz, handleResetCredentials, handleRestoreClient, handleSaveCredentials, isSavingCreds, loadingBlacklist, openCredentialPopoverId, runningClients, saveCredsError, selectedRunId, selectedRunObj, selectedTz, setCredCustomEmail, setCredCustomPass, setCredSelectedType, setCredShowPass, setCredUseDefaultPass, setOpenCredentialPopoverId, fromDate, toDate, viewMode }}
          />}

          {activeSection === 'errors' && <ErrorsView
            errors={currentErrors}
            filteredErrors={filteredErrors}
            loading={errorsQueryState.status === 'loading'}
            error={errorsQueryState.status === 'error' ? errorsQueryState.error : ''}
            errorFilter={errorFilter}
            onFilterChange={setErrorFilter}
            onRefresh={fetchErrors}
            selectedTz={selectedTz}
            selectedRunId={selectedRunId}
            selectedRunObj={selectedRunObj}
            viewMode={viewMode}
            fromDate={fromDate}
            toDate={toDate}
            formatInTz={formatInTz}
          />}

          {activeSection === 'logs' && <LogsView
            filteredLogs={filteredLogs}
            error={logsError}
            logFilter={logFilter}
            onFilterChange={setLogFilter}
            autoScroll={autoScrollLogs}
            onAutoScrollChange={setAutoScrollLogs}
            logsEndRef={logsEndRef}
            selectedTz={selectedTz}
            formatInTz={formatInTz}
          />}

          {activeSection === 'graphs' && <GraphsModal
            key={selectedTz}
            inline
            isOpen={true}
            onClose={() => setActiveSection('all-stats')}
            selectedTz={selectedTz}
            viewMode={viewMode}
            selectedRunId={selectedRunId}
            selectedRunObj={selectedRunObj}
          />}
        </main>
      </div>

      {/* MOBILE BOTTOM TAB BAR */}
      <nav
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#0f1014]/90 backdrop-blur-xl border-t border-white/[0.075] px-2.5 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] grid grid-cols-4 gap-1"
        aria-label="Mobile Navigation"
      >
        <button
          type="button"
          onClick={() => setActiveSection('all-stats')}
          className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[11px] font-medium transition-colors ${activeSection === 'all-stats' ? 'bg-white/[0.08] text-zinc-100 font-semibold' : 'text-zinc-500'}`}
        >
          <span>Clients</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveSection('errors')}
          className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[11px] font-medium transition-colors ${activeSection === 'errors' ? 'bg-white/[0.08] text-zinc-100 font-semibold' : 'text-zinc-500'}`}
        >
          <span>Failed ({stats.totals.total_failed || 0})</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveSection('logs')}
          className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[11px] font-medium transition-colors ${activeSection === 'logs' ? 'bg-white/[0.08] text-zinc-100 font-semibold' : 'text-zinc-500'}`}
        >
          <span>Logs</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveSection('graphs')}
          className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[11px] font-medium transition-colors ${activeSection === 'graphs' ? 'bg-white/[0.08] text-zinc-100 font-semibold' : 'text-zinc-500'}`}
        >
          <span>Graphs</span>
        </button>
      </nav>

      {/* 4. "ALL STATS" POP-UP MODAL (BOTTOM SHEET ON MOBILE) */}
      {selectedClient && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/70 backdrop-blur-sm transition-all">
          <div className="bg-[#14151a] border border-white/[0.13] rounded-t-2xl sm:rounded-2xl shadow-2xl w-full max-w-4xl max-h-[88vh] flex flex-col overflow-hidden">
            <div className="sm:hidden w-10 h-1 rounded-full bg-white/20 mx-auto mt-2.5" />

            {/* Modal Header */}
            <div className="px-6 py-4 border-b border-zinc-800 flex items-center justify-between bg-[#000000]">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-bold text-white tracking-tight">
                    Client Stats: <span className="text-blue-400 font-mono">{selectedClient.applywizz_id}</span>
                  </h2>
                </div>
                <p className="text-xs text-zinc-400 mt-0.5">
                  {selectedClient.company_email || 'No company email assigned'} &bull; {viewMode === 'run' ? `Run: ${selectedRunObj?.name || selectedRunId || 'Selected Run'}` : `Date: ${fromDate} to ${toDate}`}
                </p>
              </div>

              <button
                onClick={closeClientModal}
                className="p-1.5 hover:bg-zinc-800 rounded-xl text-zinc-400 hover:text-zinc-100 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 space-y-6 overflow-y-auto flex-1">

              {/* Client Top Stats (5 Metric Boxes) */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                <div className="bg-[#000000] border border-zinc-800 rounded-xl p-3">
                  <p className="text-[10px] font-medium text-zinc-400 uppercase tracking-wider">Completed</p>
                  <p className="text-xl font-bold text-zinc-100 mt-1">{clientCompleted}</p>
                </div>
                <div className="bg-[#000000] border border-zinc-800 rounded-xl p-3">
                  <p className="text-[10px] font-medium text-zinc-400 uppercase tracking-wider">Zoho Skipped</p>
                  <p className="text-xl font-bold text-amber-400 mt-1">{clientZohoSkipped}</p>
                </div>
                <div className="bg-[#000000] border border-zinc-800 rounded-xl p-3">
                  <p className="text-[10px] font-medium text-zinc-400 uppercase tracking-wider">Clean Completed</p>
                  <p className="text-xl font-bold text-emerald-400 mt-1">{clientCleanCompleted}</p>
                </div>
                <div className="bg-[#000000] border border-zinc-800 rounded-xl p-3">
                  <p className="text-[10px] font-medium text-zinc-400 uppercase tracking-wider">Preflight Failed</p>
                  <p className="text-xl font-bold text-amber-400 mt-1">{clientPreflightFailed}</p>
                </div>
                <div className="bg-[#000000] border border-zinc-800 rounded-xl p-3">
                  <p className="text-[10px] font-medium text-zinc-400 uppercase tracking-wider">Failed</p>
                  <p className="text-xl font-bold text-rose-400 mt-1">{clientFailed}</p>
                </div>
              </div>

              {/* Status Filter Tabs */}
              <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800/80 pb-3">
                <button
                  onClick={() => setClientFilter('all')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${clientFilter === 'all'
                    ? 'bg-zinc-100 text-zinc-950'
                    : 'bg-zinc-800/70 text-zinc-400 hover:text-zinc-200'
                    }`}
                >
                  All ({clientJobs.length})
                </button>
                <button
                  onClick={() => setClientFilter('completed')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${clientFilter === 'completed'
                    ? 'bg-blue-600 text-white'
                    : 'bg-zinc-800/70 text-zinc-400 hover:text-zinc-200'
                    }`}
                >
                  Completed ({clientCompleted})
                </button>
                <button
                  onClick={() => setClientFilter('zoho_skipped')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${clientFilter === 'zoho_skipped'
                    ? 'bg-amber-600 text-white'
                    : 'bg-zinc-800/70 text-zinc-400 hover:text-zinc-200'
                    }`}
                >
                  Zoho Skipped ({clientZohoSkipped})
                </button>
                <button
                  onClick={() => setClientFilter('clean')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${clientFilter === 'clean'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-zinc-800/70 text-zinc-400 hover:text-zinc-200'
                    }`}
                >
                  Clean Completed ({clientCleanCompleted})
                </button>
                <button
                  onClick={() => setClientFilter('preflight_failed')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${clientFilter === 'preflight_failed'
                    ? 'bg-amber-600 text-white'
                    : 'bg-zinc-800/70 text-zinc-400 hover:text-zinc-200'
                    }`}
                >
                  Preflight Failed ({clientPreflightFailed})
                </button>
                <button
                  onClick={() => setClientFilter('failed')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${clientFilter === 'failed'
                    ? 'bg-rose-600 text-white'
                    : 'bg-zinc-800/70 text-zinc-400 hover:text-zinc-200'
                    }`}
                >
                  Failed ({clientFailed})
                </button>
              </div>

              {/* Jobs Table */}
              <div className="border border-zinc-800 rounded-xl overflow-hidden">
                <div className="overflow-x-auto max-h-[350px]">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#000000] text-zinc-400 uppercase tracking-wider font-semibold sticky top-0 border-b border-zinc-800">
                      <tr>
                        <th className="px-3 py-3 w-10 text-center text-zinc-500 font-mono">#</th>
                        <th className="px-4 py-3">Time ({selectedTz})</th>
                        <th className="px-4 py-3">Company</th>
                        <th className="px-4 py-3">Job Title</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3 text-center">Screenshot</th>
                        <th className="px-4 py-3">Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/60 bg-[#000000]">
                      {loadingJobs ? (
                        <tr>
                          <td colSpan="7" className="px-4 py-10 text-center text-zinc-500">
                            <div className="inline-flex items-center gap-2">
                              <RefreshCw className="w-4 h-4 animate-spin text-blue-500" />
                              <span>Loading client history...</span>
                            </div>
                          </td>
                        </tr>
                      ) : filteredClientJobs.length === 0 ? (
                        <tr>
                          <td colSpan="7" className="px-4 py-10 text-center text-zinc-500">
                            No jobs found matching this status filter.
                          </td>
                        </tr>
                      ) : (
                        filteredClientJobs.map((job, idx) => (
                          <tr key={idx} className="hover:bg-zinc-800/30 transition-colors">
                            <td className="px-3 py-3 text-zinc-500 font-mono text-center font-medium">
                              {idx + 1}
                            </td>
                            <td className="px-4 py-3 whitespace-nowrap text-zinc-500 font-mono text-[11px]">
                              {job.time ? formatInTz(job.time, selectedTz, 'datetime-short') : '-'}
                            </td>
                            <td className="px-4 py-3 font-medium text-zinc-200">{job.company}</td>
                            <td className="px-4 py-3 text-blue-400 truncate max-w-xs">
                              <a
                                href={job.url}
                                target="_blank"
                                rel="noreferrer"
                                className="hover:underline inline-flex items-center gap-1"
                              >
                                <span>{job.name}</span>
                                <ExternalLink className="w-3 h-3 shrink-0" />
                              </a>
                            </td>
                            <td className="px-4 py-3">
                              {job.status === 'Completed' ? (
                                <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium bg-emerald-500/10 border border-emerald-500/20 text-emerald-400">
                                  Completed
                                </span>
                              ) : job.reason === 'no_apply_button' ? (
                                <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium bg-amber-500/10 border border-amber-500/20 text-amber-400">
                                  Preflight Failed
                                </span>
                              ) : (
                                <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium bg-rose-500/10 border border-rose-500/20 text-rose-400">
                                  Failed
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-3 text-center">
                              {job.screenshot ? (
                                <button
                                  type="button"
                                  onClick={() => openPreviewScreenshot(job)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-zinc-800 hover:bg-zinc-700 text-blue-400 hover:text-blue-300 rounded-lg text-[11px] font-medium transition-all border border-zinc-700 hover:border-blue-500/40"
                                  title="View screenshot proof"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  <span>View</span>
                                </button>
                              ) : (
                                <span className="text-zinc-600">-</span>
                              )}
                            </td>
                            <td className="px-4 py-3 text-zinc-400 font-mono text-[11px] max-w-xs truncate" title={job.reason}>
                              {job.reason === 'no_apply_button' ? (
                                <span className="text-amber-400 font-semibold">
                                  No apply button / Expired
                                </span>
                              ) : job.reason ? (
                                <span className={job.reason.toLowerCase().includes('zoho') ? 'text-amber-400' : 'text-zinc-300'}>
                                  {job.reason}
                                </span>
                              ) : (
                                <span className="text-zinc-600">-</span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

            </div>

          </div>
        </div>
      )}

      {/* Purge Client Confirmation Modal */}
      {clientToPurge && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-150">
          <div className="bg-[#000000] border border-zinc-800 rounded-2xl w-full max-w-md shadow-2xl p-6 relative flex flex-col">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white tracking-tight">Purge Client Queue & Backlog</h3>
                <p className="text-xs text-zinc-400 font-mono mt-0.5">{clientToPurge.applywizz_id}</p>
              </div>
            </div>

            <div className="text-xs text-zinc-300 space-y-2 mb-6 bg-zinc-900/50 border border-zinc-800/80 p-3.5 rounded-xl">
              <p>
                Are you sure you want to completely purge <span className="text-red-400 font-mono font-semibold">{clientToPurge.applywizz_id}</span>?
              </p>
              <ul className="list-disc pl-4 space-y-1 text-zinc-400">
                <li>Removes all pending job links from RAM and DB live queue.</li>
                <li>Wipes all job links from the master backlog.</li>
                <li>Stops any pending automation for this client immediately.</li>
                <li>Any currently active Chromium worker tab will finish gracefully.</li>
                <li>Other clients will NOT be affected.</li>
              </ul>
            </div>

            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setClientToPurge(null)}
                disabled={isPurgingClient}
                className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 rounded-xl text-xs font-semibold transition-all border border-zinc-700 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmPurge}
                disabled={isPurgingClient}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-red-600 hover:bg-red-500 active:bg-red-700 text-white rounded-xl text-xs font-semibold transition-all shadow-lg shadow-red-900/20 disabled:opacity-50"
              >
                {isPurgingClient ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Purging...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Confirm Purge</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cap-Extension Run Confirmation Modal */}
      {clientToExtendRun && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-150">
          <div className="bg-[#000000] border border-zinc-800 rounded-2xl w-full max-w-md shadow-2xl p-6 relative flex flex-col">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-400 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white tracking-tight">Run Cap Reached</h3>
                <p className="text-xs text-zinc-400 font-mono mt-0.5">{clientToExtendRun.applywizz_id}</p>
              </div>
            </div>

            <div className="text-xs text-zinc-300 space-y-2 mb-6 bg-zinc-900/50 border border-zinc-800/80 p-3.5 rounded-xl">
              <p>
                <span className="text-amber-400 font-mono font-semibold">{clientToExtendRun.applywizz_id}</span> has already completed <span className="font-bold text-white">{clientToExtendRun.completed_count ?? 10}</span> jobs this 5 PM–2 AM run (cap is 10).
              </p>
              <p className="text-zinc-400">
                Do you want to extend their cap and queue their unapplied scraped jobs anyway?
              </p>
            </div>

            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setClientToExtendRun(null)}
                className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 rounded-xl text-xs font-semibold transition-all border border-zinc-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => executeRunClient(clientToExtendRun, true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white rounded-xl text-xs font-semibold transition-all shadow-lg shadow-emerald-900/20"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>Extend Cap & Run</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {purgeToast && (
        <div className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl shadow-2xl flex items-center gap-3 border text-xs font-medium animate-in fade-in slide-in-from-bottom-5 duration-200 ${purgeToast.type === 'success'
            ? 'bg-emerald-950/90 border-emerald-700 text-emerald-200'
            : 'bg-red-950/90 border-red-700 text-red-200'
          }`}>
          {purgeToast.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
          )}
          <span>{purgeToast.message}</span>
          <button
            onClick={() => setPurgeToast(null)}
            className="ml-2 text-zinc-400 hover:text-zinc-100"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Credential Toast Notification */}
      {credToast && (
        <div className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl shadow-2xl flex items-center gap-3 border text-xs font-medium animate-in fade-in slide-in-from-bottom-5 duration-200 ${credToast.type === 'success'
            ? 'bg-emerald-950/90 border-emerald-700 text-emerald-200'
            : 'bg-red-950/90 border-red-700 text-red-200'
          }`}>
          {credToast.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
          )}
          <span>{credToast.message}</span>
          <button
            onClick={() => setCredToast(null)}
            className="ml-2 text-zinc-400 hover:text-zinc-100"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Date Range Split-Pane Modal */}
      {isDatePickerOpen && (() => {
        // Calendar calculations based on selected timezone
        const todayObj = parseISO(getTodayInTz(selectedTz));
        const monthStart = startOfMonth(calendarMonth);
        const monthEnd = endOfMonth(calendarMonth);
        const calendarStart = startOfWeek(monthStart, { weekStartsOn: 1 });
        const calendarEnd = endOfWeek(monthEnd, { weekStartsOn: 1 });
        const calendarDays = eachDayOfInterval({ start: calendarStart, end: calendarEnd });

        // Dynamic suggestions matching screenshot
        const suggestions = [
          {
            id: 'today',
            title: 'Today',
            from: format(todayObj, 'yyyy-MM-dd'),
            to: format(todayObj, 'yyyy-MM-dd'),
            dateText: format(todayObj, 'd MMM yy')
          },
          {
            id: 'this-week',
            title: 'This week',
            from: format(startOfWeek(todayObj, { weekStartsOn: 1 }), 'yyyy-MM-dd'),
            to: format(endOfWeek(todayObj, { weekStartsOn: 1 }), 'yyyy-MM-dd'),
            dateText: `${format(startOfWeek(todayObj, { weekStartsOn: 1 }), 'd MMM yy')} - ${format(endOfWeek(todayObj, { weekStartsOn: 1 }), 'd MMM yy')}`
          },
          {
            id: 'last-7-days',
            title: 'Last 7 days',
            from: format(subDays(todayObj, 6), 'yyyy-MM-dd'),
            to: format(todayObj, 'yyyy-MM-dd'),
            dateText: `${format(subDays(todayObj, 6), 'd MMM yy')} - ${format(todayObj, 'd MMM yy')}`
          },
          {
            id: 'this-month',
            title: 'This month',
            from: format(startOfMonth(todayObj), 'yyyy-MM-dd'),
            to: format(endOfMonth(todayObj), 'yyyy-MM-dd'),
            dateText: `${format(startOfMonth(todayObj), 'd MMM yy')} - ${format(endOfMonth(todayObj), 'd MMM yy')}`
          },
          {
            id: 'last-31-days',
            title: 'Last 31 days',
            from: format(subDays(todayObj, 30), 'yyyy-MM-dd'),
            to: format(todayObj, 'yyyy-MM-dd'),
            dateText: `${format(subDays(todayObj, 30), 'd MMM yy')} - ${format(todayObj, 'd MMM yy')}`
          },
          {
            id: 'this-year',
            title: 'This year',
            from: format(startOfYear(todayObj), 'yyyy-MM-dd'),
            to: format(endOfYear(todayObj), 'yyyy-MM-dd'),
            dateText: `${format(startOfYear(todayObj), 'd MMM yy')} - ${format(endOfYear(todayObj), 'd MMM yy')}`
          }
        ];

        const handleDayClick = (day) => {
          const dStr = format(day, 'yyyy-MM-dd');
          if (!selectingEnd) {
            setTempFromDate(dStr);
            setTempToDate(dStr);
            setSelectingEnd(true);
          } else {
            if (dStr < tempFromDate) {
              setTempToDate(tempFromDate);
              setTempFromDate(dStr);
            } else {
              setTempToDate(dStr);
            }
            setSelectingEnd(false);
          }
        };

        const selectSuggestion = (s) => {
          setTempFromDate(s.from);
          setTempToDate(s.to);
          setSelectingEnd(false);
          try {
            setCalendarMonth(parseISO(s.from));
          } catch { }
        };

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-150">
            {/* Click outside backdrop */}
            <div
              className="fixed inset-0"
              onClick={() => setIsDatePickerOpen(false)}
            />

            {/* Modal Card matching screenshot model */}
            <div className="relative z-10 w-[620px] max-w-[95vw] bg-[#000000] border border-zinc-800 rounded-2xl shadow-2xl flex flex-col overflow-hidden animate-in zoom-in-95 duration-100">

              {/* Top Body (Split: Left Calendar & Inputs, Right Suggestions) */}
              <div className="flex flex-col sm:flex-row divide-y sm:divide-y-0 sm:divide-x divide-zinc-800">

                {/* LEFT PANE: Inputs & Calendar */}
                <div className="p-4 sm:w-[350px] flex flex-col">

                  {/* From & To Preview Inputs */}
                  <div className="grid grid-cols-2 gap-2.5 mb-4">
                    <div>
                      <span className="block text-[11px] font-medium text-zinc-400 mb-1">From ({selectedTz})</span>
                      <div className="flex items-center justify-between px-2.5 py-1.5 bg-zinc-900 border border-zinc-700/80 rounded-xl text-xs text-zinc-100 shadow-sm">
                        <span className="truncate">{formatFriendly(tempFromDate) || '-'}</span>
                        <Calendar className="w-3.5 h-3.5 text-blue-400 shrink-0 ml-1" />
                      </div>
                    </div>
                    <div>
                      <span className="block text-[11px] font-medium text-zinc-400 mb-1">To ({selectedTz})</span>
                      <div className="flex items-center justify-between px-2.5 py-1.5 bg-zinc-900 border border-zinc-700/80 rounded-xl text-xs text-zinc-100 shadow-sm">
                        <span className="truncate">{formatFriendly(tempToDate) || '-'}</span>
                        <Calendar className="w-3.5 h-3.5 text-blue-400 shrink-0 ml-1" />
                      </div>
                    </div>
                  </div>

                  {/* Month Navigation */}
                  <div className="flex items-center justify-between mb-3 px-1">
                    <h3 className="text-sm font-bold text-white tracking-tight">
                      {format(calendarMonth, 'MMMM yyyy')}
                    </h3>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setCalendarMonth(prev => subMonths(prev, 1))}
                        className="p-1.5 hover:bg-zinc-800 active:bg-zinc-700 rounded-lg text-zinc-400 hover:text-zinc-100 border border-zinc-800 transition-colors"
                        title="Previous Month"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setCalendarMonth(prev => addMonths(prev, 1))}
                        className="p-1.5 hover:bg-zinc-800 active:bg-zinc-700 rounded-lg text-zinc-400 hover:text-zinc-100 border border-zinc-800 transition-colors"
                        title="Next Month"
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Day of Week Headers */}
                  <div className="grid grid-cols-7 gap-1 text-center mb-1">
                    {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(name => (
                      <div key={name} className="text-[11px] font-semibold text-zinc-400 py-1">
                        {name}
                      </div>
                    ))}
                  </div>

                  {/* Interactive Calendar Grid with continuous Range Ribbon */}
                  <div className="grid grid-cols-7 gap-y-1">
                    {calendarDays.map((day) => {
                      const dStr = format(day, 'yyyy-MM-dd');
                      const inCurrentMonth = isSameMonth(day, calendarMonth);
                      const isToday = isSameDay(day, todayObj);
                      const isStart = tempFromDate && dStr === tempFromDate;
                      const isEnd = tempToDate && dStr === tempToDate;
                      const hasRange = tempFromDate && tempToDate && tempFromDate < tempToDate;
                      const isBetween = hasRange && dStr > tempFromDate && dStr < tempToDate;

                      return (
                        <div
                          key={dStr}
                          onClick={() => handleDayClick(day)}
                          className="h-8 w-full flex items-center justify-center relative cursor-pointer group"
                        >
                          {/* Range Highlight Ribbon */}
                          {isBetween && (
                            <div className="absolute inset-y-0.5 inset-x-0 bg-blue-600/20" />
                          )}
                          {isStart && hasRange && (
                            <div className="absolute inset-y-0.5 left-1/2 right-0 bg-blue-600/20" />
                          )}
                          {isEnd && hasRange && (
                            <div className="absolute inset-y-0.5 left-0 right-1/2 bg-blue-600/20" />
                          )}

                          {/* Day Circle / Text */}
                          <div className={`relative z-10 w-7 h-7 rounded-full flex flex-col items-center justify-center text-xs transition-all ${isStart || isEnd
                              ? 'bg-blue-600 text-white font-bold shadow-md shadow-blue-600/40'
                              : isBetween
                                ? 'text-blue-200 font-medium'
                                : inCurrentMonth
                                  ? 'text-zinc-200 group-hover:bg-zinc-800'
                                  : 'text-zinc-600 group-hover:bg-zinc-900'
                            }`}>
                            <span>{format(day, 'd')}</span>
                            {isToday && !isStart && !isEnd && (
                              <div className="w-1 h-1 rounded-full bg-rose-500 absolute bottom-0.5" />
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                </div>

                {/* RIGHT PANE: Suggestions Sidebar */}
                <div className="p-4 sm:w-[270px] bg-zinc-950/40 flex flex-col justify-between">
                  <div>
                    <h4 className="text-xs font-bold text-blue-400 tracking-wide mb-3">Suggestions</h4>
                    <div className="space-y-1.5">
                      {suggestions.map((s) => {
                        const active = tempFromDate === s.from && tempToDate === s.to;
                        return (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => selectSuggestion(s)}
                            className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-left text-xs transition-all ${active
                                ? 'bg-blue-600/20 border border-blue-500/40 text-blue-200 shadow-sm'
                                : 'text-zinc-300 hover:text-white hover:bg-zinc-900 border border-transparent'
                              }`}
                          >
                            <span className="font-semibold text-zinc-200">{s.title}</span>
                            <span className={`text-[10px] font-mono shrink-0 ml-2 ${active ? 'text-blue-300' : 'text-zinc-500'}`}>
                              {s.dateText}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

              </div>

              {/* FOOTER BAR: Cancel & Apply */}
              <div className="border-t border-zinc-800 px-4 py-3 flex items-center justify-between bg-zinc-950/60">
                <button
                  type="button"
                  onClick={() => setIsDatePickerOpen(false)}
                  className="text-xs font-medium text-zinc-400 hover:text-zinc-100 underline-offset-4 hover:underline transition-colors px-1"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleApplyDates}
                  className="px-6 py-2 bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white font-semibold rounded-xl text-xs shadow-lg shadow-blue-600/35 transition-all"
                >
                  Apply
                </button>
              </div>

            </div>
          </div>
        );
      })()}

      {/* In-App Screenshot Preview Modal */}
      {previewScreenshot && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-in fade-in duration-150">
          <div
            className="fixed inset-0"
            onClick={closePreviewScreenshot}
          />

          <div className="relative z-10 w-full max-w-5xl h-[90vh] max-h-[90vh] bg-[#000000] border border-zinc-800 rounded-2xl shadow-2xl flex flex-col overflow-hidden animate-in zoom-in-95 duration-150">
            {/* Modal Header */}
            <div className="px-5 py-3.5 border-b border-zinc-800 flex items-center justify-between bg-zinc-950/80 shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg bg-blue-500/10 border border-blue-500/20 text-blue-400 flex items-center justify-center shrink-0">
                  <Eye className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-white tracking-tight truncate max-w-md">
                    {previewScreenshot.name || 'Application Screenshot Proof'}
                  </h3>
                  <p className="text-xs text-zinc-400 truncate">
                    {previewScreenshot.company} {previewScreenshot.time ? `• ${formatInTz(previewScreenshot.time, selectedTz, 'full')}` : ''}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setScreenshotZoomed(prev => !prev)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 hover:text-white rounded-xl text-xs font-semibold transition-all border border-zinc-700"
                  title={screenshotZoomed ? "Fit image to window width" : "View at 100% native resolution"}
                >
                  {screenshotZoomed ? (
                    <>
                      <ZoomOut className="w-3.5 h-3.5 text-blue-400" />
                      <span>Fit Width</span>
                    </>
                  ) : (
                    <>
                      <ZoomIn className="w-3.5 h-3.5 text-blue-400" />
                      <span>Actual Size</span>
                    </>
                  )}
                </button>
                {previewScreenshot.url && (
                  <a
                    href={previewScreenshot.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 hover:text-white rounded-xl text-xs font-semibold transition-all border border-zinc-700"
                    title="Open full image in a new tab"
                  >
                    <span>Open in New Tab</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
                <button
                  type="button"
                  onClick={closePreviewScreenshot}
                  className="p-1.5 hover:bg-zinc-800 rounded-lg text-zinc-400 hover:text-zinc-100 transition-colors"
                  title="Close preview (Esc)"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Screenshot Image Body */}
            <div className="flex-1 min-h-0 overflow-y-auto overflow-x-auto p-4 sm:p-6 bg-zinc-950/60 flex justify-center items-start">
              {previewScreenshot.loading ? (
                <div className="py-12 text-sm text-zinc-400">Loading screenshot...</div>
              ) : previewScreenshot.error ? (
                <div className="py-12 text-sm text-red-400">{previewScreenshot.error}</div>
              ) : previewScreenshot.url ? (
                <img
                  src={previewScreenshot.url}
                  alt="Dice Application Proof"
                  onClick={() => setScreenshotZoomed(prev => !prev)}
                  className={`rounded-xl border border-zinc-800 shadow-2xl transition-all duration-150 ${screenshotZoomed
                      ? 'max-w-none w-auto cursor-zoom-out'
                      : 'max-w-full h-auto object-contain cursor-zoom-in'
                    }`}
                  title={screenshotZoomed ? "Click to fit width" : "Click to view full size"}
                  loading="lazy"
                />
              ) : null}
            </div>
          </div>
        </div>
      )}

    </div>
  );
}

export default App;
