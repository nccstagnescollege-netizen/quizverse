/**
 * Phase 28 - Centralized Anti-Cheating Control Center Service
 * Interfaces with FastAPI endpoints at /api/v1/security-center/*
 */

import { cachedAdminFetchJson, invalidateAdminCache } from '../lib/adminFetchCache';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000/api/v1';

function invalidateSecurityCaches(): void {
  invalidateAdminCache('/security-center');
  invalidateAdminCache('/quizzes');
}

export interface SecurityOverviewStats {
  active_examinations_count: number;
  active_attempts_count: number;
  connected_students_count: number;
  interrupted_students_count: number;
  open_incidents_count: number;
  critical_incidents_count: number;
  awaiting_action_incidents_count: number;
  seb_active_count: number;
  native_mobile_active_count: number;
  standard_browser_count: number;
  proctoring_sessions_count: number;
  pending_recovery_count: number;
  last_refresh_timestamp: string;
}

export interface SecurityHealthItem {
  component: string;
  status: 'OPERATIONAL' | 'DEGRADED' | 'UNAVAILABLE' | 'NOT_CONFIGURED' | 'CRITICAL' | string;
  latency_ms?: number | null;
  details?: string | null;
  last_checked: string;
}

export interface SecurityHealthResponse {
  overall_status: 'HEALTHY' | 'DEGRADED' | 'CRITICAL' | string;
  checks: SecurityHealthItem[];
  timestamp: string;
}

export interface SecurityPolicyTemplate {
  id: string;
  template_name: string;
  code: string;
  description?: string | null;
  is_system_template: boolean;
  configuration_payload: Record<string, any>;
  required_capabilities?: string[] | null;
  platform_limitations?: string[] | null;
  created_at: string;
  updated_at: string;
}

export interface PolicyValidationResult {
  is_valid: boolean;
  conflicts: string[];
  warnings: string[];
  recommendations: string[];
  supported_platforms: string[];
  unsupported_platforms: string[];
}

export interface CapabilityItem {
  feature_name: string;
  description: string;
  standard_browser: 'SUPPORTED' | 'LIMITED' | 'UNAVAILABLE' | string;
  seb_desktop: 'SUPPORTED' | 'LIMITED' | 'UNAVAILABLE' | string;
  android_native: 'SUPPORTED' | 'LIMITED' | 'UNAVAILABLE' | string;
  ios_browser: 'SUPPORTED' | 'LIMITED' | 'UNAVAILABLE' | string;
  technical_boundary_note: string;
}

export interface DeviceCapabilityMatrixResponse {
  platforms: string[];
  capabilities: CapabilityItem[];
  last_updated: string;
}

export interface DeviceCompatibilityCheckResponse {
  can_enter: boolean;
  security_mode: string;
  compatibility_level: 'FULL' | 'LIMITED' | 'INCOMPATIBLE' | string;
  reasons: string[];
  recommended_actions: string[];
}

export interface LiveExamSessionItem {
  attempt_id: string;
  quiz_id: string;
  quiz_title: string;
  student_id: string;
  student_name: string;
  student_identifier?: string | null;
  status: string;
  device_category: string;
  browser_or_app: string;
  security_mode: string;
  connection_status: 'ONLINE' | 'DEGRADED' | 'OFFLINE' | string;
  last_heartbeat_at?: string | null;
  server_remaining_seconds: number;
  watermark_code?: string | null;
  proctoring_risk_score?: number | null;
  proctoring_risk_level?: string | null;
  incident_count: number;
  critical_incident_count: number;
}

export interface LiveExamSessionListResponse {
  total_active: number;
  sessions: LiveExamSessionItem[];
}

export interface SecurityActionRequest {
  action_type: 'SEND_WARNING' | 'FLAG_ATTEMPT' | 'PAUSE_EXAM' | 'PERMIT_RECOVERY' | 'REVOKE_SESSION' | 'TERMINATE_ATTEMPT';
  attempt_id: string;
  quiz_id: string;
  reason: string;
  confirmation_code?: string;
}

export interface SecurityActionExecuteResponse {
  success: boolean;
  action_type: string;
  attempt_id: string;
  previous_status: string;
  new_status: string;
  message: string;
  audit_event_id: string;
}

export interface SecurityReportsData {
  total_events_count: number;
  incident_category_breakdown: Record<string, number>;
  incident_severity_breakdown: Record<string, number>;
  security_mode_distribution: Record<string, number>;
  network_interruption_rate: number;
  examination_recovery_rate: number;
  false_positive_rate: number;
  timeline_distribution: Array<Record<string, any>>;
}

export interface PrivacyRetentionPolicy {
  id: string;
  data_category: string;
  retention_days: number;
  purpose_of_collection: string;
  anonymization_procedure?: string | null;
  requires_explicit_consent: boolean;
  is_locked: boolean;
  updated_at: string;
}

export interface SecurityAuditEvent {
  id: string;
  actor_id?: string | null;
  actor_role: string;
  actor_name: string;
  action: string;
  target_type: string;
  target_id?: string | null;
  reason?: string | null;
  outcome: string;
  details?: Record<string, any> | null;
  timestamp: string;
}

class SecurityCenterService {
  private getHeaders(token: string) {
    return {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    };
  }

  private async extractError(res: Response, fallback: string): Promise<string> {
    const err = await res.json().catch(() => ({}));
    return err.error?.message || err.detail || fallback;
  }

  async getOverview(token: string): Promise<SecurityOverviewStats> {
    const res = await fetch(`${API_BASE_URL}/security-center/overview`, {
      headers: this.getHeaders(token),
    });
    if (!res.ok) {
      throw new Error(await this.extractError(res, 'Failed to fetch security overview stats'));
    }
    return res.json();
  }

  async getHealth(token: string): Promise<SecurityHealthResponse> {
    const res = await fetch(`${API_BASE_URL}/security-center/health`, {
      headers: this.getHeaders(token),
    });
    if (!res.ok) {
      throw new Error(await this.extractError(res, 'Failed to fetch security subsystem health'));
    }
    return res.json();
  }

  async listPolicyTemplates(token: string): Promise<SecurityPolicyTemplate[]> {
    return cachedAdminFetchJson<SecurityPolicyTemplate[]>(`${API_BASE_URL}/security-center/policies`, {
      headers: this.getHeaders(token),
      ttlMs: 300_000,
      errorMessage: 'Failed to fetch policy templates',
    });
  }

  async createCustomTemplate(
    token: string,
    payload: {
      template_name: string;
      code: string;
      description?: string;
      configuration_payload: Record<string, any>;
      required_capabilities?: string[];
      platform_limitations?: string[];
    }
  ): Promise<SecurityPolicyTemplate> {
    const res = await fetch(`${API_BASE_URL}/security-center/policies`, {
      method: 'POST',
      headers: this.getHeaders(token),
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(await this.extractError(res, 'Failed to create security template'));
    }
    const data = await res.json();
    invalidateSecurityCaches();
    return data;
  }

  async validatePolicy(
    token: string,
    config: Record<string, any>,
    targetQuizId?: string
  ): Promise<PolicyValidationResult> {
    const res = await fetch(`${API_BASE_URL}/security-center/policies/validate`, {
      method: 'POST',
      headers: this.getHeaders(token),
      body: JSON.stringify({
        configuration_payload: config,
        ...(targetQuizId ? { target_quiz_id: targetQuizId } : {}),
      }),
    });
    if (!res.ok) {
      throw new Error(await this.extractError(res, 'Failed to validate security policy'));
    }
    return res.json();
  }

  async assignPolicy(
    token: string,
    payload: {
      quiz_id: string;
      template_code_or_id: string;
      custom_overrides?: Record<string, any>;
    }
  ): Promise<{
    success: boolean;
    quiz_id: string;
    template_assigned: string;
    applied_configuration: Record<string, any>;
    audit_event_id: string;
  }> {
    const res = await fetch(`${API_BASE_URL}/security-center/policies/assign`, {
      method: 'POST',
      headers: this.getHeaders(token),
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(await this.extractError(res, 'Failed to assign policy to quiz'));
    }
    const data = await res.json();
    invalidateSecurityCaches();
    return data;
  }

  async getCapabilityMatrix(token: string): Promise<DeviceCapabilityMatrixResponse> {
    return cachedAdminFetchJson<DeviceCapabilityMatrixResponse>(
      `${API_BASE_URL}/security-center/device-capabilities`,
      {
        headers: this.getHeaders(token),
        ttlMs: 300_000,
        errorMessage: 'Failed to fetch device capability matrix',
      }
    );
  }

  async checkDeviceCompatibility(
    token: string,
    payload: {
      quiz_id?: string;
      os_name: string;
      os_version?: string;
      browser_name: string;
      browser_version?: string;
      is_native_app?: boolean;
      is_seb?: boolean;
      has_camera?: boolean;
      has_microphone?: boolean;
    }
  ): Promise<DeviceCompatibilityCheckResponse> {
    const res = await fetch(`${API_BASE_URL}/security-center/device-capabilities/check`, {
      method: 'POST',
      headers: this.getHeaders(token),
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(await this.extractError(res, 'Failed to check device compatibility'));
    }
    return res.json();
  }

  async getLiveSessions(
    token: string,
    params?: { quiz_id?: string; status?: string; search?: string }
  ): Promise<LiveExamSessionItem[]> {
    const searchParams = new URLSearchParams();
    if (params?.quiz_id) searchParams.append('quiz_id', params.quiz_id);
    if (params?.status) searchParams.append('status', params.status);
    if (params?.search) searchParams.append('search', params.search);

    const qs = searchParams.toString();
    const url = `${API_BASE_URL}/security-center/live-exams${qs ? `?${qs}` : ''}`;
    const res = await fetch(url, {
      headers: this.getHeaders(token),
    });
    if (!res.ok) {
      throw new Error(await this.extractError(res, 'Failed to fetch live monitoring sessions'));
    }
    const data: LiveExamSessionListResponse | LiveExamSessionItem[] = await res.json();
    return Array.isArray(data) ? data : data.sessions || [];
  }

  async executeSecurityAction(
    token: string,
    payload: SecurityActionRequest
  ): Promise<SecurityActionExecuteResponse> {
    const res = await fetch(`${API_BASE_URL}/security-center/actions/execute`, {
      method: 'POST',
      headers: this.getHeaders(token),
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(await this.extractError(res, 'Failed to execute security action'));
    }
    return res.json();
  }

  async getSecurityReports(token: string, quizId?: string): Promise<SecurityReportsData> {
    const qs = quizId ? `?quiz_id=${encodeURIComponent(quizId)}` : '';
    const res = await fetch(`${API_BASE_URL}/security-center/reports${qs}`, {
      headers: this.getHeaders(token),
    });
    if (!res.ok) {
      throw new Error(await this.extractError(res, 'Failed to fetch security analytics reports'));
    }
    return res.json();
  }

  async getPrivacyPolicies(token: string): Promise<PrivacyRetentionPolicy[]> {
    return cachedAdminFetchJson<PrivacyRetentionPolicy[]>(`${API_BASE_URL}/security-center/privacy`, {
      headers: this.getHeaders(token),
      ttlMs: 300_000,
      errorMessage: 'Failed to fetch privacy retention policies',
    });
  }

  async updatePrivacyRetention(
    token: string,
    payload: {
      category: string;
      retention_days: number;
      purpose_of_collection?: string;
      anonymization_procedure?: string;
    }
  ): Promise<PrivacyRetentionPolicy> {
    const res = await fetch(
      `${API_BASE_URL}/security-center/privacy/retention/${encodeURIComponent(payload.category)}`,
      {
        method: 'PUT',
        headers: this.getHeaders(token),
        body: JSON.stringify({
          retention_days: payload.retention_days,
          ...(payload.purpose_of_collection ? { purpose_of_collection: payload.purpose_of_collection } : {}),
          ...(payload.anonymization_procedure ? { anonymization_procedure: payload.anonymization_procedure } : {}),
        }),
      }
    );
    if (!res.ok) {
      throw new Error(await this.extractError(res, 'Failed to update privacy retention'));
    }
    const data = await res.json();
    invalidateSecurityCaches();
    return data;
  }

  async getAuditLogs(
    token: string,
    limit: number = 50,
    skip: number = 0,
    action?: string
  ): Promise<SecurityAuditEvent[]> {
    const searchParams = new URLSearchParams();
    searchParams.append('limit', String(limit));
    searchParams.append('skip', String(skip));
    if (action) searchParams.append('action', action);

    const res = await fetch(`${API_BASE_URL}/security-center/audit-logs?${searchParams.toString()}`, {
      headers: this.getHeaders(token),
    });
    if (!res.ok) {
      throw new Error(await this.extractError(res, 'Failed to fetch security audit logs'));
    }
    return res.json();
  }
}

export const securityCenterService = new SecurityCenterService();
