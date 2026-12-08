'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { resolveIceServers } from '@/lib/webrtcIce';
import { withJitter } from '@/hooks/useVisibilityPolling';
import {
  Camera,
  CameraOff,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Maximize2,
  Minimize2,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Pin,
  PinOff,
  Radio,
  Search,
  Filter,
  RefreshCw,
  AlertTriangle,
  ShieldAlert,
  MessageSquare,
  Send,
  X,
  Wifi,
  Users,
  CheckCircle2,
  Monitor,
  MonitorOff,
  Smartphone,
} from 'lucide-react';
import {
  monitoringService,
  MediaParticipantSessionItem,
  MediaFeedResponse,
  WebRTCSignalMessage,
} from '@/services/monitoringService';

interface LiveWebRTCGridProps {
  token: string;
  quizId: string;
}

export function LiveWebRTCGrid({ token, quizId }: LiveWebRTCGridProps) {
  const [feed, setFeed] = useState<MediaFeedResponse | null>(null);
  const [participants, setParticipants] = useState<MediaParticipantSessionItem[]>([]);
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [error, setError] = useState<string | null>(null);

  // Audio Monitoring State (Strict Individual Exclusivity)
  const [activeListeningStudentId, setActiveListeningStudentId] = useState<string | null>(null);
  const [isAudioMuted, setIsAudioMuted] = useState<boolean>(false);
  const [audioUpdating, setAudioUpdating] = useState<boolean>(false);

  // Enlargement & Pagination State
  const [enlargedStudent, setEnlargedStudent] = useState<MediaParticipantSessionItem | null>(null);
  const [enlargedZoom, setEnlargedZoom] = useState<number>(1);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(8);
  const visiblePeerIdsRef = useRef<Set<string>>(new Set());

  // Two-Way Communication Modal State
  const [commTargetStudent, setCommTargetStudent] = useState<MediaParticipantSessionItem | null>(null);
  const [commType, setCommType] = useState<string>('instruction');
  const [commMessage, setCommMessage] = useState<string>('');
  const [commSubmitting, setCommSubmitting] = useState<boolean>(false);
  const [commSuccess, setCommSuccess] = useState<string | null>(null);

  // WebRTC Peer Connections map: peerId -> RTCPeerConnection
  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const remoteStreamsRef = useRef<Map<string, MediaStream>>(new Map());
  const iceStatesRef = useRef<Map<string, string>>(new Map());
  const videoReadyPeersRef = useRef<Set<string>>(new Set());
  const relayFramesRef = useRef<Map<string, string>>(new Map());

  // Dedicated Desktop Screen Share Peer Connections & Streams
  const screenPeerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const remoteScreenStreamsRef = useRef<Map<string, MediaStream>>(new Map());
  const screenReadyPeersRef = useRef<Set<string>>(new Set());
  const screenRelayFramesRef = useRef<Map<string, string>>(new Map());
  const screenPendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const [screenStatusByPeer, setScreenStatusByPeer] = useState<Record<string, 'idle' | 'requested' | 'sharing' | 'declined'>>({});
  const [viewModeByPeer, setViewModeByPeer] = useState<Record<string, 'camera' | 'screen'>>({});
  const outgoingSignalsRef = useRef<WebRTCSignalMessage[]>([]);
  const lastJoinProbeRef = useRef<Map<string, number>>(new Map());
  const pendingIceCandidatesRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const flushSignalTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isExchangingSignalsRef = useRef<boolean>(false);
  const needsSignalResyncRef = useRef<boolean>(false);
  const [streamVersion, setStreamVersion] = useState(0);
  const localPeerIdRef = useRef<string>(`admin-peer-${Math.random().toString(36).substring(2, 9)}`);
  const sessionTokenRef = useRef<string | null>(null);
  const lastSessionInitAttemptRef = useRef<number>(0);
  const iceServersRef = useRef<RTCIceServer[] | null>(null);
  const audioOutputRef = useRef<HTMLAudioElement | null>(null);
  const pollIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const signalIntervalRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 1. Initialize invigilator media session (with retry guard)
  const initInvigilatorSession = useCallback(async () => {
    if (!token || !quizId || sessionTokenRef.current) return;
    const nowMs = Date.now();
    if (nowMs - lastSessionInitAttemptRef.current < 5000) return;
    lastSessionInitAttemptRef.current = nowMs;
    try {
      const sess = await monitoringService.initMediaSession(token, quizId, {
        peer_id: localPeerIdRef.current,
        role: 'invigilator',
      });
      sessionTokenRef.current = sess.session_token;
      if (Array.isArray(sess.ice_servers) && sess.ice_servers.length > 0) {
        iceServersRef.current = sess.ice_servers;
      }
    } catch (err: any) {
      console.warn('Invigilator WebRTC session init deferred:', err);
    }
  }, [token, quizId]);

  // 1.1 Poll WebRTC signals for incoming student camera/microphone streams (serialized)
  const exchangeInvigilatorSignals = useCallback(async () => {
    const sessTok = sessionTokenRef.current;
    if (!sessTok) return;
    if (isExchangingSignalsRef.current) {
      needsSignalResyncRef.current = true;
      return;
    }
    isExchangingSignalsRef.current = true;
    try {
      const scheduleFlush = (delayMs = 50) => {
        if (flushSignalTimerRef.current) return;
        flushSignalTimerRef.current = setTimeout(() => {
          flushSignalTimerRef.current = null;
          exchangeInvigilatorSignals();
        }, delayMs);
      };

      const outgoing = outgoingSignalsRef.current.splice(0);
      const resp = await monitoringService.sendWebRTCSignals(sessTok, outgoing);
      for (const sig of resp.signals || []) {
        const sender = sig.sender_peer_id;
        if (!sender) continue;
        const isScreenSignal = sig.metadata?.channel === 'screen';

        if (sig.type === 'ping' && sig.metadata?.frame_data_url) {
          if (isScreenSignal) {
            screenRelayFramesRef.current.set(sender, String(sig.metadata.frame_data_url));
            setScreenStatusByPeer((prev) => ({ ...prev, [sender]: 'sharing' }));
            setViewModeByPeer((prev) => (prev[sender] ? prev : { ...prev, [sender]: 'screen' }));
          } else {
            relayFramesRef.current.set(sender, String(sig.metadata.frame_data_url));
          }
          setStreamVersion((v) => v + 1);
        } else if (sig.type === 'screen_status') {
          if (sig.metadata?.active) {
            setScreenStatusByPeer((prev) => ({ ...prev, [sender]: 'sharing' }));
            setViewModeByPeer((prev) => ({ ...prev, [sender]: 'screen' }));
          } else {
            try {
              screenPeerConnectionsRef.current.get(sender)?.close();
            } catch {}
            screenPeerConnectionsRef.current.delete(sender);
            remoteScreenStreamsRef.current.delete(sender);
            screenReadyPeersRef.current.delete(sender);
            screenRelayFramesRef.current.delete(sender);
            screenPendingIceRef.current.delete(sender);
            setScreenStatusByPeer((prev) => ({
              ...prev,
              [sender]: sig.metadata?.declined ? 'declined' : 'idle',
            }));
            setViewModeByPeer((prev) => ({ ...prev, [sender]: 'camera' }));
          }
          setStreamVersion((v) => v + 1);
        } else if (sig.type === 'join' && sig.metadata?.role === 'student') {
          const existingPc = peerConnectionsRef.current.get(sender);
          if (!existingPc || existingPc.iceConnectionState === 'failed' || existingPc.iceConnectionState === 'closed' || existingPc.iceConnectionState === 'disconnected') {
            outgoingSignalsRef.current.push({
              type: 'join',
              sender_peer_id: localPeerIdRef.current,
              target_peer_id: sender,
              metadata: { role: 'invigilator' },
            });
            scheduleFlush(100);
          }
        } else if (sig.type === 'offer' && sig.sdp && isScreenSignal) {
          const existing = screenPeerConnectionsRef.current.get(sender);
          if (existing) existing.close();
          screenReadyPeersRef.current.delete(sender);

          const pc = new RTCPeerConnection({ iceServers: resolveIceServers(iceServersRef.current) });
          screenPeerConnectionsRef.current.set(sender, pc);

          pc.ontrack = (ev) => {
            if (!ev.track) return;
            const prev = remoteScreenStreamsRef.current.get(sender);
            const tracks = prev ? prev.getTracks().filter((t) => t.id !== ev.track.id) : [];
            tracks.push(ev.track);
            const nextStream = new MediaStream(tracks);
            remoteScreenStreamsRef.current.set(sender, nextStream);
            ev.track.onmute = () => {
              screenReadyPeersRef.current.delete(sender);
              setStreamVersion((v) => v + 1);
            };
            ev.track.onunmute = () => {
              setStreamVersion((v) => v + 1);
            };
            ev.track.onended = () => {
              screenReadyPeersRef.current.delete(sender);
              setStreamVersion((v) => v + 1);
            };
            setScreenStatusByPeer((prevStatus) => ({ ...prevStatus, [sender]: 'sharing' }));
            setViewModeByPeer((prevView) => ({ ...prevView, [sender]: 'screen' }));
            setStreamVersion((v) => v + 1);
          };

          pc.oniceconnectionstatechange = () => {
            if (pc.iceConnectionState === 'disconnected') {
              screenReadyPeersRef.current.delete(sender);
              setStreamVersion((v) => v + 1);
            } else if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed') {
              screenPeerConnectionsRef.current.delete(sender);
              remoteScreenStreamsRef.current.delete(sender);
              screenReadyPeersRef.current.delete(sender);
              setStreamVersion((v) => v + 1);
            }
          };

          pc.onicecandidate = (ev) => {
            if (ev.candidate) {
              outgoingSignalsRef.current.push({
                type: 'candidate',
                sender_peer_id: localPeerIdRef.current,
                target_peer_id: sender,
                candidate: ev.candidate.toJSON() as Record<string, any>,
                metadata: { channel: 'screen' },
              });
              scheduleFlush(150);
            }
          };

          await pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: sig.sdp }));
          const queued = screenPendingIceRef.current.get(sender) || [];
          screenPendingIceRef.current.delete(sender);
          for (const cand of queued) {
            await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          }

          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          outgoingSignalsRef.current.push({
            type: 'answer',
            sender_peer_id: localPeerIdRef.current,
            target_peer_id: sender,
            sdp: answer.sdp,
            metadata: { channel: 'screen' },
          });
          scheduleFlush(100);
        } else if (sig.type === 'offer' && sig.sdp) {
          const existing = peerConnectionsRef.current.get(sender);
          if (existing) existing.close();
          videoReadyPeersRef.current.delete(sender);

          const pc = new RTCPeerConnection({ iceServers: resolveIceServers(iceServersRef.current) });
          peerConnectionsRef.current.set(sender, pc);
          iceStatesRef.current.set(sender, pc.iceConnectionState);

          pc.ontrack = (ev) => {
            if (!ev.track) return;
            const prev = remoteStreamsRef.current.get(sender);
            const tracks = prev ? prev.getTracks().filter((t) => t.id !== ev.track.id) : [];
            tracks.push(ev.track);
            const nextStream = new MediaStream(tracks);
            remoteStreamsRef.current.set(sender, nextStream);
            ev.track.onmute = () => {
              if (ev.track.kind === 'video') {
                videoReadyPeersRef.current.delete(sender);
                setStreamVersion((v) => v + 1);
              }
            };
            ev.track.onunmute = () => {
              setStreamVersion((v) => v + 1);
            };
            ev.track.onended = () => {
              if (ev.track.kind === 'video') {
                videoReadyPeersRef.current.delete(sender);
                setStreamVersion((v) => v + 1);
              }
            };
            setStreamVersion((v) => v + 1);
          };

          pc.oniceconnectionstatechange = () => {
            iceStatesRef.current.set(sender, pc.iceConnectionState);
            if (pc.iceConnectionState === 'disconnected') {
              videoReadyPeersRef.current.delete(sender);
            } else if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed') {
              peerConnectionsRef.current.delete(sender);
              remoteStreamsRef.current.delete(sender);
              videoReadyPeersRef.current.delete(sender);
            }
            setStreamVersion((v) => v + 1);
          };

          pc.onicecandidate = (ev) => {
            if (ev.candidate) {
              outgoingSignalsRef.current.push({
                type: 'candidate',
                sender_peer_id: localPeerIdRef.current,
                target_peer_id: sender,
                candidate: ev.candidate.toJSON() as Record<string, any>,
              });
              scheduleFlush(50);
            }
          };

          await pc.setRemoteDescription(new RTCSessionDescription({ type: 'offer', sdp: sig.sdp }));
          const queued = pendingIceCandidatesRef.current.get(sender) || [];
          pendingIceCandidatesRef.current.delete(sender);
          for (const cand of queued) {
            await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          }

          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          outgoingSignalsRef.current.push({
            type: 'answer',
            sender_peer_id: localPeerIdRef.current,
            target_peer_id: sender,
            sdp: answer.sdp,
          });
          scheduleFlush(50);
        } else if (sig.type === 'candidate' && sig.candidate) {
          const cand = sig.candidate as RTCIceCandidateInit;
          const pcMap = isScreenSignal ? screenPeerConnectionsRef.current : peerConnectionsRef.current;
          const iceMap = isScreenSignal ? screenPendingIceRef.current : pendingIceCandidatesRef.current;
          const pc = pcMap.get(sender);
          if (pc && pc.remoteDescription) {
            await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          } else {
            const q = iceMap.get(sender) || [];
            q.push(cand);
            iceMap.set(sender, q);
          }
        }
      }
    } catch (err: any) {
      const msg = String(err?.message || '').toLowerCase();
      if (msg.includes('invalid') || msg.includes('expired') || msg.includes('401')) {
        sessionTokenRef.current = null;
      }
    } finally {
      isExchangingSignalsRef.current = false;
      if (needsSignalResyncRef.current) {
        needsSignalResyncRef.current = false;
        setTimeout(() => exchangeInvigilatorSignals(), 80);
      }
    }
  }, []);

  // 2. Fetch live media telemetry feed
  const fetchFeed = useCallback(async (isManual = false) => {
    if (!token || !quizId) return;
    if (isManual) setRefreshing(true);
    try {
      if (!sessionTokenRef.current) {
        await initInvigilatorSession();
      }
      const data = await monitoringService.getMediaFeed(token, quizId);
      setError(null);
      setFeed(data);
      const list = data.participants || [];
      setParticipants(list);
      if (data.active_audio_listening_student_id) {
        setActiveListeningStudentId(data.active_audio_listening_student_id);
      }
      // Request WebRTC offers ONLY for students visible on the current page (plus active audio/enlarged)
      if (sessionTokenRef.current) {
        const nowMs = Date.now();
        for (const p of list) {
          if (!p.peer_id || !visiblePeerIdsRef.current.has(p.peer_id)) {
            continue;
          }
          const existingPc = peerConnectionsRef.current.get(p.peer_id);
          const pcBroken = !existingPc || existingPc.iceConnectionState === 'failed' || existingPc.iceConnectionState === 'closed';
          if (
            !p.peer_id.startsWith('attempt-') &&
            (p.stream_status === 'LIVE' || p.camera_status === 'Connected' || p.microphone_status === 'Connected') &&
            !remoteStreamsRef.current.has(p.peer_id) &&
            pcBroken
          ) {
            const lastProbe = lastJoinProbeRef.current.get(p.peer_id) || 0;
            if (nowMs - lastProbe > 10000) {
              lastJoinProbeRef.current.set(p.peer_id, nowMs);
              outgoingSignalsRef.current.push({
                type: 'join',
                sender_peer_id: localPeerIdRef.current,
                target_peer_id: p.peer_id,
                metadata: { role: 'invigilator' },
              });
              exchangeInvigilatorSignals();
            }
          }
        }
      }
    } catch (err: any) {
      setError(err.message || 'Unable to load media telemetry');
    } finally {
      setLoading(false);
      if (isManual) setRefreshing(false);
    }
  }, [token, quizId, exchangeInvigilatorSignals, initInvigilatorSession]);

  useEffect(() => {
    let active = true;
    initInvigilatorSession().then(() => {
      if (active) exchangeInvigilatorSignals();
    });
    fetchFeed();

    // Poll telemetry feed with ±20% jitter, pausing when tab is hidden
    const scheduleFeedPoll = () => {
      if (!active) return;
      pollIntervalRef.current = setTimeout(async () => {
        if (!active) return;
        if (typeof document === 'undefined' || !document.hidden) {
          await fetchFeed();
        }
        scheduleFeedPoll();
      }, withJitter(5000));
    };
    scheduleFeedPoll();

    // Fast WebRTC signaling: 450ms while connecting/handshaking, 1.5s while receiving relay, 10s ±20% steady state
    const getMonitorSignalDelayMs = (): number => {
      if (outgoingSignalsRef.current.length > 0) return 350;
      const visiblePeers = Array.from(visiblePeerIdsRef.current);
      const anyNeedsFastOffer = visiblePeers.some((pid) => {
        const pc = peerConnectionsRef.current.get(pid);
        return (!pc || pc.iceConnectionState === 'new' || pc.iceConnectionState === 'checking') && !relayFramesRef.current.has(pid);
      });
      if (anyNeedsFastOffer) return 450;
      const anyUsingRelay = visiblePeers.some((pid) => !videoReadyPeersRef.current.has(pid));
      return anyUsingRelay ? 1500 : withJitter(10000);
    };

    const scheduleSignalTick = () => {
      if (!active) return;
      signalIntervalRef.current = setTimeout(async () => {
        if (!active) return;
        if (typeof document === 'undefined' || !document.hidden) {
          await exchangeInvigilatorSignals();
        }
        scheduleSignalTick();
      }, getMonitorSignalDelayMs());
    };
    scheduleSignalTick();

    const handleVisibilityChange = () => {
      if (active && typeof document !== 'undefined' && !document.hidden) {
        fetchFeed();
        exchangeInvigilatorSignals();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      active = false;
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      if (pollIntervalRef.current) clearTimeout(pollIntervalRef.current);
      if (signalIntervalRef.current) clearTimeout(signalIntervalRef.current);
      if (flushSignalTimerRef.current) clearTimeout(flushSignalTimerRef.current);
      // Clean up peer connections
      peerConnectionsRef.current.forEach((pc) => pc.close());
      peerConnectionsRef.current.clear();
      remoteStreamsRef.current.clear();
      pendingIceCandidatesRef.current.clear();
      screenPeerConnectionsRef.current.forEach((pc) => pc.close());
      screenPeerConnectionsRef.current.clear();
      remoteScreenStreamsRef.current.clear();
      screenPendingIceRef.current.clear();
    };
  }, [initInvigilatorSession, exchangeInvigilatorSignals, fetchFeed]);

  // Keep dedicated single-student <audio> bound to live remote audio tracks whenever stream updates
  useEffect(() => {
    const audioEl = audioOutputRef.current;
    if (!audioEl) return;
    if (!activeListeningStudentId) {
      audioEl.srcObject = null;
      return;
    }
    const targetObj = participants.find(
      (p) => (p.candidate_id && p.candidate_id === activeListeningStudentId) || p.id === activeListeningStudentId
    );
    const stream =
      (targetObj ? remoteStreamsRef.current.get(targetObj.peer_id) : undefined) ||
      remoteStreamsRef.current.get(activeListeningStudentId);
    if (stream && stream.getAudioTracks().length > 0) {
      if (audioEl.srcObject !== stream) {
        audioEl.srcObject = stream;
      }
      audioEl.muted = isAudioMuted;
      audioEl.play().catch(() => {});
    }
  }, [activeListeningStudentId, participants, streamVersion, isAudioMuted]);

  // 3. Audio Listening Handler (Strict Individual Audio Playback)
  const handleToggleAudio = async (studentId: string) => {
    setAudioUpdating(true);
    const newTarget = activeListeningStudentId === studentId ? null : studentId;

    // Synchronously unlock/bind audio inside user gesture so browser autoplay never blocks playback
    if (newTarget && audioOutputRef.current) {
      const targetObj = participants.find(
        (p) => (p.candidate_id && p.candidate_id === newTarget) || p.id === newTarget
      );
      const stream =
        (targetObj ? remoteStreamsRef.current.get(targetObj.peer_id) : undefined) ||
        remoteStreamsRef.current.get(newTarget);
      if (stream && stream.getAudioTracks().length > 0) {
        audioOutputRef.current.srcObject = stream;
      }
      audioOutputRef.current.muted = false;
      audioOutputRef.current.play().catch(() => {});
    }

    try {
      await monitoringService.setAudioListeningTarget(
        token,
        quizId,
        studentId,
        newTarget !== null,
      );
      setActiveListeningStudentId(newTarget);
      setIsAudioMuted(false);

      if (!newTarget && audioOutputRef.current) {
        audioOutputRef.current.srcObject = null;
      }
    } catch (err: any) {
      console.error('Failed to update audio listening target:', err);
    } finally {
      setAudioUpdating(false);
    }
  };

  const handleStopAudio = async () => {
    if (!activeListeningStudentId) return;
    setAudioUpdating(true);
    try {
      await monitoringService.setAudioListeningTarget(
        token,
        quizId,
        activeListeningStudentId,
        false,
      );
      setActiveListeningStudentId(null);
      if (audioOutputRef.current) {
        audioOutputRef.current.srcObject = null;
      }
    } catch (err: any) {
      console.error('Failed to stop audio:', err);
    } finally {
      setAudioUpdating(false);
    }
  };

  // 4. Pin / Unpin Student
  const togglePin = (id: string) => {
    setPinnedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // 4.1 Request / Stop On-Demand Desktop Screen Share (Mobile stays strictly camera-only)
  const handleToggleScreenShare = (p: MediaParticipantSessionItem) => {
    if (!p.peer_id || p.peer_id.startsWith('attempt-') || !sessionTokenRef.current) return;
    const isMobile =
      p.device_info?.device_platform === 'mobile' || p.device_info?.screen_share_supported === false;
    if (isMobile) return;

    const currentStatus =
      screenStatusByPeer[p.peer_id] || (p.device_info?.screen_share_active ? 'sharing' : 'idle');

    if (currentStatus === 'sharing' || currentStatus === 'requested') {
      outgoingSignalsRef.current.push({
        type: 'screen_stop',
        sender_peer_id: localPeerIdRef.current,
        target_peer_id: p.peer_id,
        metadata: { channel: 'screen' },
      });
      try {
        screenPeerConnectionsRef.current.get(p.peer_id)?.close();
      } catch {}
      screenPeerConnectionsRef.current.delete(p.peer_id);
      remoteScreenStreamsRef.current.delete(p.peer_id);
      screenReadyPeersRef.current.delete(p.peer_id);
      screenRelayFramesRef.current.delete(p.peer_id);
      screenPendingIceRef.current.delete(p.peer_id);
      setScreenStatusByPeer((prev) => ({ ...prev, [p.peer_id]: 'idle' }));
      setViewModeByPeer((prev) => ({ ...prev, [p.peer_id]: 'camera' }));
      setStreamVersion((v) => v + 1);
    } else {
      outgoingSignalsRef.current.push({
        type: 'screen_request',
        sender_peer_id: localPeerIdRef.current,
        target_peer_id: p.peer_id,
        metadata: { channel: 'screen', max_fps: 5, max_bitrate_kbps: 200 },
      });
      setScreenStatusByPeer((prev) => ({ ...prev, [p.peer_id]: 'requested' }));
    }
    exchangeInvigilatorSignals();
  };

  // 5. Send Two-Way Communication
  const handleSendCommunication = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commTargetStudent || !commMessage.trim()) return;
    setCommSubmitting(true);
    setCommSuccess(null);
    try {
      await monitoringService.sendTwoWayCommunication(token, quizId, {
        student_id: commTargetStudent.candidate_id || commTargetStudent.id,
        comm_type: commType,
        message: commMessage.trim(),
      });
      setCommSuccess(`Delivered ${commType.replace('_', ' ')} to ${commTargetStudent.candidate_name}.`);
      setCommMessage('');
      setTimeout(() => {
        setCommTargetStudent(null);
        setCommSuccess(null);
      }, 1500);
    } catch (err: any) {
      setError(err.message || 'Failed to send communication');
    } finally {
      setCommSubmitting(false);
    }
  };

  // Filter & Sort Participants (Pinned on top)
  const filteredParticipants = participants
    .filter((p) => {
      const name = (p.candidate_name || '').toLowerCase();
      const email = (p.candidate_email || '').toLowerCase();
      const term = searchTerm.trim().toLowerCase();
      const matchesSearch = !term || name.includes(term) || email.includes(term);

      if (!matchesSearch) return false;
      if (statusFilter === 'ALL') return true;
      if (statusFilter === 'CONNECTED') return p.camera_status === 'Connected' && p.microphone_status === 'Connected';
      if (statusFilter === 'ALERT') return p.camera_status !== 'Connected' || p.microphone_status !== 'Connected';
      if (statusFilter === 'STREAM_LIVE') return p.stream_status === 'LIVE' || p.stream_status === 'ONLINE';
      return true;
    })
    .sort((a, b) => {
      const aPinned = pinnedIds.has(a.id) ? 1 : 0;
      const bPinned = pinnedIds.has(b.id) ? 1 : 0;
      return bPinned - aPinned;
    });

  const totalFiltered = filteredParticipants.length;
  const totalPages = pageSize > 0 ? Math.max(1, Math.ceil(totalFiltered / pageSize)) : 1;
  const safePage = Math.min(currentPage, totalPages);
  const visibleParticipants =
    pageSize > 0
      ? filteredParticipants.slice((safePage - 1) * pageSize, safePage * pageSize)
      : filteredParticipants;

  // Reset to page 1 when filters/search shrink the list below current page
  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(1);
    }
  }, [currentPage, totalPages]);

  // Keep visiblePeerIdsRef synced and close off-page WebRTC streams so browser decodes only visible page
  useEffect(() => {
    const nextVisible = new Set<string>();
    for (const p of visibleParticipants) {
      if (p.peer_id && !p.peer_id.startsWith('attempt-')) {
        nextVisible.add(p.peer_id);
      }
    }
    if (enlargedStudent?.peer_id && !enlargedStudent.peer_id.startsWith('attempt-')) {
      nextVisible.add(enlargedStudent.peer_id);
    }
    if (activeListeningStudentId) {
      const target = participants.find(
        (p) => (p.candidate_id && p.candidate_id === activeListeningStudentId) || p.id === activeListeningStudentId,
      );
      if (target?.peer_id && !target.peer_id.startsWith('attempt-')) {
        nextVisible.add(target.peer_id);
      }
    }
    visiblePeerIdsRef.current = nextVisible;

    // Tear down off-page WebRTC peer connections so client CPU/bandwidth stays bounded
    Array.from(peerConnectionsRef.current.keys()).forEach((pid) => {
      if (!nextVisible.has(pid)) {
        try {
          peerConnectionsRef.current.get(pid)?.close();
        } catch {}
        peerConnectionsRef.current.delete(pid);
        remoteStreamsRef.current.delete(pid);
        videoReadyPeersRef.current.delete(pid);
        iceStatesRef.current.delete(pid);
        lastJoinProbeRef.current.delete(pid);
      }
    });
    Array.from(screenPeerConnectionsRef.current.keys()).forEach((pid) => {
      if (!nextVisible.has(pid)) {
        try {
          screenPeerConnectionsRef.current.get(pid)?.close();
        } catch {}
        screenPeerConnectionsRef.current.delete(pid);
        remoteScreenStreamsRef.current.delete(pid);
        screenReadyPeersRef.current.delete(pid);
        screenPendingIceRef.current.delete(pid);
      }
    });

    // Prompt visible peers without a stream yet to send an offer promptly
    if (sessionTokenRef.current) {
      const nowMs = Date.now();
      let queued = false;
      nextVisible.forEach((pid) => {
        const pObj = participants.find((item) => item.peer_id === pid);
        const wantsCam = Boolean(pObj && (pObj.camera_status === 'Connected' || pObj.microphone_status === 'Connected'));
        const wantsScreen = Boolean(pObj?.device_info?.screen_share_active);
        const hasCamConn = remoteStreamsRef.current.has(pid) || peerConnectionsRef.current.has(pid);
        const hasScreenConn = remoteScreenStreamsRef.current.has(pid) || screenPeerConnectionsRef.current.has(pid);
        const needsProbe = (wantsCam && !hasCamConn) || (wantsScreen && !hasScreenConn);
        if (needsProbe) {
          const lastProbe = lastJoinProbeRef.current.get(pid) || 0;
          if (nowMs - lastProbe > 8000) {
            lastJoinProbeRef.current.set(pid, nowMs);
            outgoingSignalsRef.current.push({
              type: 'join',
              sender_peer_id: localPeerIdRef.current,
              target_peer_id: pid,
              metadata: { role: 'invigilator' },
            });
            queued = true;
          }
        }
      });
      if (queued) exchangeInvigilatorSignals();
    }
  }, [visibleParticipants, enlargedStudent, activeListeningStudentId, participants, exchangeInvigilatorSignals]);

  const activeStudentListeningObj = participants.find(
    (p) => (p.candidate_id && p.candidate_id === activeListeningStudentId) || p.id === activeListeningStudentId
  );

  return (
    <div className="space-y-6">
      {/* Hidden dedicated audio output element for strictly single-student listening */}
      <audio ref={audioOutputRef} autoPlay playsInline muted={isAudioMuted} className="hidden" />

      {/* Top Telemetry KPI Bar */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className="bg-card border border-border p-4 rounded-xl shadow-xs">
          <div className="flex items-center space-x-2 text-muted-foreground text-xs font-semibold uppercase">
            <Users className="w-4 h-4 text-primary" />
            <span>Active Candidates</span>
          </div>
          <div className="text-2xl font-black text-foreground mt-1">
            {feed?.total_active_participants || participants.length}
          </div>
        </div>

        <div className="bg-card border border-border p-4 rounded-xl shadow-xs">
          <div className="flex items-center space-x-2 text-muted-foreground text-xs font-semibold uppercase">
            <Camera className="w-4 h-4 text-emerald-500" />
            <span>Connected Cameras</span>
          </div>
          <div className="text-2xl font-black text-emerald-600 dark:text-emerald-400 mt-1">
            {feed?.connected_cameras || 0}
          </div>
        </div>

        <div className="bg-card border border-border p-4 rounded-xl shadow-xs">
          <div className="flex items-center space-x-2 text-muted-foreground text-xs font-semibold uppercase">
            <Mic className="w-4 h-4 text-blue-500" />
            <span>Connected Mics</span>
          </div>
          <div className="text-2xl font-black text-blue-600 dark:text-blue-400 mt-1">
            {feed?.connected_microphones || 0}
          </div>
        </div>

        <div className="bg-card border border-border p-4 rounded-xl shadow-xs">
          <div className="flex items-center space-x-2 text-muted-foreground text-xs font-semibold uppercase">
            <Radio className="w-4 h-4 text-rose-500" />
            <span>Active Audio Listen</span>
          </div>
          <div className="text-sm font-bold text-foreground mt-1 truncate">
            {activeStudentListeningObj ? (
              <span className="text-emerald-500 flex items-center space-x-1">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-ping inline-block" />
                <span>{activeStudentListeningObj.candidate_name}</span>
              </span>
            ) : (
              <span className="text-muted-foreground">Video Only (Muted)</span>
            )}
          </div>
        </div>
      </div>

      {/* Multi-Student Audio Management Panel (Section 7) */}
      <div className="bg-card border-2 border-primary/20 rounded-xl p-4 sm:p-5 shadow-sm space-y-3">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 border-b border-border pb-3">
          <div className="flex items-center space-x-2">
            <div className="p-2 bg-primary/10 text-primary rounded-lg">
              <Volume2 className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-foreground">Dedicated Audio Monitoring Panel</h3>
              <p className="text-xs text-muted-foreground">
                Strict single-student microphone listening. Audio is played strictly for one student at a time; all other student streams remain muted.
              </p>
            </div>
          </div>

          {activeListeningStudentId && (
            <div className="flex items-center space-x-2">
              <button
                type="button"
                onClick={() => setIsAudioMuted(!isAudioMuted)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors flex items-center space-x-1.5 ${
                  isAudioMuted
                    ? 'bg-amber-500/10 text-amber-600 border-amber-500/30'
                    : 'bg-secondary text-foreground border-border hover:bg-secondary/80'
                }`}
              >
                {isAudioMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                <span>{isAudioMuted ? 'Unmute Output' : 'Mute Output'}</span>
              </button>

              <button
                type="button"
                onClick={handleStopAudio}
                disabled={audioUpdating}
                className="px-3 py-1.5 text-xs font-bold text-destructive bg-destructive/10 hover:bg-destructive/20 rounded-lg border border-destructive/30 transition-colors"
              >
                Stop Listening
              </button>
            </div>
          )}
        </div>

        {/* Selected Audio Target Details */}
        {activeStudentListeningObj ? (
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 bg-muted/40 p-3 rounded-lg text-xs">
            <div>
              <span className="text-muted-foreground block">Monitored Candidate</span>
              <span className="font-bold text-foreground">{activeStudentListeningObj.candidate_name}</span>
            </div>
            <div>
              <span className="text-muted-foreground block">Microphone Status</span>
              <span className={`font-semibold ${activeStudentListeningObj.microphone_status === 'Connected' ? 'text-emerald-500' : 'text-destructive'}`}>
                {activeStudentListeningObj.microphone_status}
              </span>
            </div>
            <div>
              <span className="text-muted-foreground block">Input-Level Signal</span>
              <span className="font-mono font-bold text-primary">
                {activeStudentListeningObj.audio_level === 'input_detected'
                  ? 'Input Detected'
                  : activeStudentListeningObj.audio_level === 'low_input'
                  ? 'Low Input'
                  : 'No Input Detected'}
              </span>
            </div>
            <div>
              <span className="text-muted-foreground block">Stream Connection</span>
              <span className="font-mono text-emerald-500">Live (Encrypted WebRTC)</span>
            </div>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground italic">
            No student audio currently selected. Click &ldquo;Listen Audio&rdquo; on any student card below to monitor individual microphone audio.
          </p>
        )}
      </div>

      {/* Toolbar: Search, Filters & Manual Refresh */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="flex items-center space-x-2 flex-1 max-w-md">
          <div className="relative flex-1">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              placeholder="Search student by name or email..."
              value={searchTerm}
              onChange={(e) => {
                setSearchTerm(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full pl-9 pr-3 py-2 text-xs bg-background border border-border rounded-lg text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </div>

          <div className="relative">
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setCurrentPage(1);
              }}
              className="pl-3 pr-8 py-2 text-xs bg-background border border-border rounded-lg text-foreground appearance-none cursor-pointer"
            >
              <option value="ALL">All Statuses</option>
              <option value="CONNECTED">Connected Only</option>
              <option value="ALERT">Device Alert Only</option>
              <option value="STREAM_LIVE">Live Stream Only</option>
            </select>
            <Filter className="w-3.5 h-3.5 absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
          </div>
        </div>

        <div className="flex items-center space-x-2 self-end sm:self-auto">
          <select
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setCurrentPage(1);
            }}
            title="Live video streams per page"
            className="px-2.5 py-2 text-xs bg-background border border-border rounded-lg text-foreground cursor-pointer"
          >
            <option value={8}>8 Streams / Page</option>
            <option value={12}>12 Streams / Page</option>
            <option value={16}>16 Streams / Page</option>
            <option value={0}>All Streams ({totalFiltered})</option>
          </select>

          <button
            type="button"
            onClick={() => fetchFeed(true)}
            disabled={refreshing}
            className="px-3.5 py-2 text-xs font-semibold text-foreground bg-secondary hover:bg-secondary/80 rounded-lg border border-border transition-colors flex items-center justify-center space-x-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>Refresh Live Grid</span>
          </button>
        </div>
      </div>

      {/* Error Banner */}
      {error && (
        <div className="p-3 bg-destructive/10 border border-destructive/30 rounded-lg text-xs text-destructive flex items-center space-x-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Multi-Student Live Grid */}
      {loading ? (
        <div className="py-20 flex flex-col items-center justify-center text-muted-foreground space-y-3">
          <RefreshCw className="w-8 h-8 animate-spin text-primary" />
          <p className="text-xs">Connecting live examination streams...</p>
        </div>
      ) : filteredParticipants.length === 0 ? (
        <div className="py-20 text-center bg-card border border-border rounded-xl space-y-3">
          <Users className="w-10 h-10 text-muted-foreground mx-auto" />
          <h4 className="text-sm font-bold text-foreground">No Student Media Streams Found</h4>
          <p className="text-xs text-muted-foreground max-w-sm mx-auto">
            {participants.length > 0 && (searchTerm || statusFilter !== 'ALL')
              ? `${participants.length} online student(s) found, but none match the current filter criteria.`
              : 'Students will appear in the grid once they enter the examination room and connect.'}
          </p>
          {participants.length > 0 && (searchTerm || statusFilter !== 'ALL') && (
            <button
              type="button"
              onClick={() => {
                setSearchTerm('');
                setStatusFilter('ALL');
              }}
              className="px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-primary text-primary-foreground hover:opacity-90 transition-opacity"
            >
              Reset Filters ({participants.length} Online)
            </button>
          )}
        </div>
      ) : (
        <>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {visibleParticipants.map((p) => {
            const isPinned = pinnedIds.has(p.id);
            const isListening = activeListeningStudentId === (p.candidate_id || p.id);
            const hasDeviceAlert = p.camera_status !== 'Connected' || p.microphone_status !== 'Connected';
            const remoteStream = remoteStreamsRef.current.get(p.peer_id);
            const screenStream = remoteScreenStreamsRef.current.get(p.peer_id);
            const screenRelay = screenRelayFramesRef.current.get(p.peer_id);
            const isMobileCandidate =
              p.device_info?.device_platform === 'mobile' || p.device_info?.screen_share_supported === false;
            const screenStatus =
              screenStatusByPeer[p.peer_id] || (p.device_info?.screen_share_active ? 'sharing' : 'idle');
            const hasScreenLive = Boolean(screenStream || screenRelay || screenStatus === 'sharing');
            const activeView = viewModeByPeer[p.peer_id] === 'screen' && (hasScreenLive || screenStatus === 'requested') ? 'screen' : 'camera';

            return (
              <div
                key={p.id}
                className={`bg-card rounded-xl border transition-all overflow-hidden shadow-xs flex flex-col ${
                  isPinned
                    ? 'border-primary ring-2 ring-primary/20'
                    : hasDeviceAlert
                    ? 'border-amber-500/50'
                    : 'border-border'
                }`}
              >
                {/* Video Container (Strictly Muted to prevent audio mixing) */}
                <div className="relative aspect-video w-full bg-black/95 overflow-hidden flex items-center justify-center">
                  {(() => {
                    if (activeView === 'screen') {
                      const screenVideoTrack = screenStream?.getVideoTracks()[0];
                      const hasScreenTrack = Boolean(
                        screenVideoTrack && screenVideoTrack.readyState === 'live' && !screenVideoTrack.muted,
                      );
                      const isScreenPlaying = hasScreenTrack && screenReadyPeersRef.current.has(p.peer_id);
                      return (
                        <div className="w-full h-full flex items-center justify-center relative">
                          {screenRelay && (
                            <img
                              src={screenRelay}
                              alt={`${p.candidate_name} live screen share`}
                              className="absolute inset-0 w-full h-full object-contain"
                            />
                          )}
                          {screenStream && screenStream.getVideoTracks().length > 0 && (
                            <video
                              ref={(el) => {
                                if (el && screenStream && el.srcObject !== screenStream) {
                                  el.srcObject = screenStream;
                                  el.muted = true;
                                  el.playsInline = true;
                                  el.autoplay = true;
                                  el.play().catch(() => {});
                                }
                              }}
                              onLoadedData={(e) => {
                                if ((e.currentTarget as HTMLVideoElement).videoWidth > 0) {
                                  screenReadyPeersRef.current.add(p.peer_id);
                                  setStreamVersion((v) => v + 1);
                                }
                              }}
                              onPlaying={(e) => {
                                if ((e.currentTarget as HTMLVideoElement).videoWidth > 0) {
                                  screenReadyPeersRef.current.add(p.peer_id);
                                  setStreamVersion((v) => v + 1);
                                }
                              }}
                              autoPlay
                              playsInline
                              muted={true}
                              className={`relative z-[5] w-full h-full object-contain transition-opacity ${
                                isScreenPlaying ? 'opacity-100' : 'opacity-0'
                              }`}
                            />
                          )}
                          {!isScreenPlaying && !screenRelay && (
                            <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-4 space-y-1.5">
                              <Monitor className="w-8 h-8 text-cyan-400 animate-pulse" />
                              <span className="text-[11px] font-mono font-bold text-cyan-400">
                                Screen Share Connected
                              </span>
                              <span className="text-[10px] text-slate-400">
                                Waiting for desktop frame (~4 FPS)...
                              </span>
                            </div>
                          )}
                          <div className="absolute inset-0 z-10 bg-gradient-to-t from-black/60 via-transparent to-transparent pointer-events-none" />
                        </div>
                      );
                    }

                    const relayFrame = relayFramesRef.current.get(p.peer_id);
                    const camTrack = remoteStream?.getVideoTracks()[0];
                    const hasVideoTrack = Boolean(camTrack && camTrack.readyState === 'live' && !camTrack.muted);
                    const isVideoPlaying = hasVideoTrack && videoReadyPeersRef.current.has(p.peer_id);
                    const iceState = iceStatesRef.current.get(p.peer_id) || 'new';

                    if (p.camera_status !== 'Connected') {
                      return (
                        <div className="flex flex-col items-center justify-center text-center p-4 space-y-1">
                          <CameraOff className="w-8 h-8 text-amber-500 animate-pulse" />
                          <span className="text-[11px] font-mono font-bold text-amber-400">
                            {p.stream_status === 'ONLINE' ? 'Online (No Camera)' : p.camera_status}
                          </span>
                        </div>
                      );
                    }

                    return (
                      <div className="w-full h-full flex items-center justify-center relative">
                        {relayFrame && (
                          <img
                            src={relayFrame}
                            alt={`${p.candidate_name} live camera relay`}
                            className="absolute inset-0 w-full h-full object-contain"
                          />
                        )}
                        {remoteStream && remoteStream.getVideoTracks().length > 0 && (
                          <video
                            ref={(el) => {
                              if (el && remoteStream && el.srcObject !== remoteStream) {
                                el.srcObject = remoteStream;
                                el.muted = true;
                                el.playsInline = true;
                                el.autoplay = true;
                                el.play().catch(() => {});
                              }
                            }}
                            onLoadedData={(e) => {
                              if ((e.currentTarget as HTMLVideoElement).videoWidth > 0) {
                                videoReadyPeersRef.current.add(p.peer_id);
                                setStreamVersion((v) => v + 1);
                              }
                            }}
                            onPlaying={(e) => {
                              if ((e.currentTarget as HTMLVideoElement).videoWidth > 0) {
                                videoReadyPeersRef.current.add(p.peer_id);
                                setStreamVersion((v) => v + 1);
                              }
                            }}
                            autoPlay
                            playsInline
                            muted={true}
                            className={`relative z-[5] w-full h-full object-contain transition-opacity ${
                              isVideoPlaying ? 'opacity-100' : 'opacity-0'
                            }`}
                          />
                        )}
                        {!isVideoPlaying && !relayFrame && (
                          <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-4 space-y-1.5">
                            <Camera className="w-8 h-8 text-emerald-400 animate-pulse" />
                            <span className="text-[11px] font-mono font-bold text-emerald-400">
                              Camera Connected
                            </span>
                            <span className="text-[10px] text-slate-400">
                              Connecting video stream ({iceState})...
                            </span>
                          </div>
                        )}
                        <div className="absolute inset-0 z-10 bg-gradient-to-t from-black/60 via-transparent to-transparent pointer-events-none" />
                      </div>
                    );
                  })()}

                  {/* Top Bar Controls on Video */}
                  <div className="absolute top-2 left-2 right-2 z-20 flex items-center justify-between pointer-events-auto">
                    <div className="flex items-center space-x-1">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold backdrop-blur-sm ${
                          p.stream_status === 'LIVE'
                            ? 'bg-emerald-500/80 text-white'
                            : 'bg-rose-500/80 text-white'
                        }`}
                      >
                        {activeView === 'screen' ? 'SCREEN: LIVE' : `STREAM: ${p.stream_status}`}
                      </span>

                      {hasScreenLive && (
                        <div className="flex items-center rounded bg-black/70 border border-white/15 p-0.5 text-[10px] font-mono">
                          <button
                            type="button"
                            onClick={() => setViewModeByPeer((prev) => ({ ...prev, [p.peer_id]: 'camera' }))}
                            className={`px-1.5 py-0.5 rounded transition-colors ${
                              activeView === 'camera' ? 'bg-primary text-white font-bold' : 'text-slate-300 hover:text-white'
                            }`}
                          >
                            Cam
                          </button>
                          <button
                            type="button"
                            onClick={() => setViewModeByPeer((prev) => ({ ...prev, [p.peer_id]: 'screen' }))}
                            className={`px-1.5 py-0.5 rounded transition-colors ${
                              activeView === 'screen' ? 'bg-cyan-600 text-white font-bold' : 'text-slate-300 hover:text-white'
                            }`}
                          >
                            Screen
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center space-x-1">
                      <button
                        type="button"
                        onClick={() => togglePin(p.id)}
                        title={isPinned ? 'Unpin card' : 'Pin to top'}
                        className={`p-1.5 rounded-full backdrop-blur-sm transition-colors ${
                          isPinned
                            ? 'bg-primary text-white'
                            : 'bg-black/50 text-white/80 hover:text-white'
                        }`}
                      >
                        {isPinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setEnlargedZoom(1);
                          setEnlargedStudent(p);
                        }}
                        title="Enlarge camera feed"
                        className="p-1.5 rounded-full bg-black/50 text-white/80 hover:text-white backdrop-blur-sm transition-colors"
                      >
                        <Maximize2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Audio Listening Active Indicator Badge */}
                  {isListening && (
                    <div className="absolute bottom-2 left-2 z-20 bg-emerald-600 text-white text-[10px] font-bold px-2 py-0.5 rounded flex items-center space-x-1 shadow-md">
                      <Volume2 className="w-3 h-3 animate-bounce" />
                      <span>AUDIO ACTIVE</span>
                    </div>
                  )}
                </div>

                {/* Card Content & Exact Specification Indicators */}
                <div className="p-3 space-y-2.5 flex-1 flex flex-col justify-between text-xs">
                  {/* Exact Indicators Layout (Section 5) */}
                  <div className="space-y-1 font-mono text-[11px]">
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">STUDENT:</span>
                      <span className="font-bold text-foreground truncate max-w-[150px]">
                        {p.candidate_name}
                      </span>
                    </div>

                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">CAMERA:</span>
                      <span
                        className={`font-semibold ${
                          p.camera_status === 'Connected' ? 'text-emerald-500' : 'text-amber-500'
                        }`}
                      >
                        {p.camera_status.toUpperCase()}
                      </span>
                    </div>

                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">MICROPHONE:</span>
                      <span
                        className={`font-semibold ${
                          p.microphone_status === 'Connected' ? 'text-emerald-500' : 'text-amber-500'
                        }`}
                      >
                        {p.microphone_status.toUpperCase()}
                      </span>
                    </div>

                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">NETWORK:</span>
                      <span
                        className={`font-semibold ${
                          p.network_quality === 'CRITICAL'
                            ? 'text-destructive'
                            : p.network_quality === 'POOR'
                            ? 'text-amber-500'
                            : 'text-emerald-500'
                        }`}
                      >
                        {p.network_quality}
                      </span>
                    </div>

                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">EXAMINATION:</span>
                      <span className="text-primary font-semibold">IN PROGRESS</span>
                    </div>

                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">SCREEN:</span>
                      {isMobileCandidate ? (
                        <span className="text-muted-foreground font-semibold">MOBILE (CAM ONLY)</span>
                      ) : hasScreenLive ? (
                        <span className="text-cyan-500 font-semibold">SHARING (~4 FPS)</span>
                      ) : screenStatus === 'requested' ? (
                        <span className="text-amber-500 font-semibold">REQUESTED</span>
                      ) : screenStatus === 'declined' ? (
                        <span className="text-rose-500 font-semibold">DECLINED</span>
                      ) : (
                        <span className="text-muted-foreground">OPTIONAL</span>
                      )}
                    </div>
                  </div>

                  {/* Actions: Listen Audio, Message & Desktop Screen Request */}
                  <div className="space-y-1.5 pt-2 border-t border-border">
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => handleToggleAudio(p.candidate_id || p.id)}
                        disabled={audioUpdating}
                        className={`px-2.5 py-1.5 rounded-lg font-semibold text-[11px] transition-colors flex items-center justify-center space-x-1 ${
                          isListening
                            ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                            : 'bg-secondary text-foreground hover:bg-secondary/80 border border-border'
                        }`}
                      >
                        {isListening ? (
                          <>
                            <VolumeX className="w-3 h-3" />
                            <span>Stop Audio</span>
                          </>
                        ) : (
                          <>
                            <Volume2 className="w-3 h-3" />
                            <span>Listen Audio</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => setCommTargetStudent(p)}
                        className="px-2.5 py-1.5 rounded-lg font-semibold text-[11px] bg-secondary text-foreground hover:bg-secondary/80 border border-border transition-colors flex items-center justify-center space-x-1"
                      >
                        <MessageSquare className="w-3 h-3 text-primary" />
                        <span>Message</span>
                      </button>
                    </div>

                    {isMobileCandidate ? (
                      <div className="w-full px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-muted/50 text-muted-foreground border border-border/60 flex items-center justify-center space-x-1.5">
                        <Smartphone className="w-3 h-3 shrink-0" />
                        <span>Mobile Candidate (Camera Only)</span>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={!p.peer_id || p.peer_id.startsWith('attempt-')}
                        onClick={() => handleToggleScreenShare(p)}
                        className={`w-full px-2.5 py-1.5 rounded-lg font-semibold text-[11px] transition-colors flex items-center justify-center space-x-1.5 disabled:opacity-45 disabled:cursor-not-allowed ${
                          hasScreenLive || screenStatus === 'requested'
                            ? 'bg-cyan-600 text-white hover:bg-cyan-700'
                            : 'bg-secondary text-foreground hover:bg-secondary/80 border border-border'
                        }`}
                      >
                        {hasScreenLive || screenStatus === 'requested' ? (
                          <>
                            <MonitorOff className="w-3 h-3 shrink-0" />
                            <span>{screenStatus === 'requested' ? 'Cancel Screen Request' : 'Stop Screen Share'}</span>
                          </>
                        ) : (
                          <>
                            <Monitor className="w-3 h-3 text-cyan-500 shrink-0" />
                            <span>Request Screen</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Grid Pagination Controls */}
        {pageSize > 0 && totalPages > 1 && (
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2 px-1 text-xs">
            <span className="text-muted-foreground">
              Showing{' '}
              <span className="font-semibold text-foreground">
                {(safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, totalFiltered)}
              </span>{' '}
              of <span className="font-semibold text-foreground">{totalFiltered}</span> students (live video streams only for active page)
            </span>
            <div className="flex items-center space-x-2">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1.5 rounded-lg border border-border bg-secondary text-foreground font-semibold hover:bg-secondary/80 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                Previous
              </button>
              <span className="px-2.5 py-1 rounded bg-muted font-mono font-semibold text-foreground">
                Page {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                className="px-3 py-1.5 rounded-lg border border-border bg-secondary text-foreground font-semibold hover:bg-secondary/80 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                Next
              </button>
            </div>
          </div>
        )}
        </>
      )}

      {/* ------------------------------------------------------------- */}
      {/* Individual Student Camera Enlargement Modal (Section 6) */}
      {/* ------------------------------------------------------------- */}
      {enlargedStudent &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="fixed inset-0 z-[100] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-xl shadow-2xl w-full max-w-4xl overflow-hidden flex flex-col max-h-[90vh]">
            {/* Header */}
            <div className="shrink-0 flex items-center justify-between p-4 border-b border-border bg-muted/40">
              <div className="flex items-center space-x-3">
                <div className="p-2 bg-primary/10 text-primary rounded-lg">
                  <Camera className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-foreground">
                    Enlarged Feed: {enlargedStudent.candidate_name}
                  </h3>
                  <p className="text-xs text-muted-foreground">{enlargedStudent.candidate_email}</p>
                </div>
              </div>

              <div className="flex items-center space-x-2">
                {/* Zoom Controls (Zoom Out / Reset / Zoom In) */}
                <div className="flex items-center bg-background border border-border rounded-lg p-0.5 space-x-0.5">
                  <button
                    type="button"
                    onClick={() => setEnlargedZoom((z) => Math.max(0.5, Number((z - 0.15).toFixed(2))))}
                    title="Zoom Out"
                    className="p-1.5 rounded text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
                  >
                    <ZoomOut className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setEnlargedZoom(1)}
                    title="Reset Zoom to Normal (100%)"
                    className="px-2 py-1 text-[11px] font-mono font-semibold text-foreground hover:bg-secondary rounded transition-colors min-w-[46px] text-center"
                  >
                    {Math.round(enlargedZoom * 100)}%
                  </button>
                  <button
                    type="button"
                    onClick={() => setEnlargedZoom((z) => Math.min(2.5, Number((z + 0.15).toFixed(2))))}
                    title="Zoom In"
                    className="p-1.5 rounded text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                  </button>
                  {enlargedZoom !== 1 && (
                    <button
                      type="button"
                      onClick={() => setEnlargedZoom(1)}
                      title="Fit to Window"
                      className="p-1.5 rounded text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {!(enlargedStudent.device_info?.device_platform === 'mobile' || enlargedStudent.device_info?.screen_share_supported === false) && (
                  <button
                    type="button"
                    disabled={!enlargedStudent.peer_id || enlargedStudent.peer_id.startsWith('attempt-')}
                    onClick={() => handleToggleScreenShare(enlargedStudent)}
                    className={`px-3 py-1.5 text-xs font-bold rounded-lg border transition-colors flex items-center space-x-1.5 disabled:opacity-45 ${
                      (screenStatusByPeer[enlargedStudent.peer_id] === 'sharing' ||
                        screenStatusByPeer[enlargedStudent.peer_id] === 'requested' ||
                        Boolean(remoteScreenStreamsRef.current.get(enlargedStudent.peer_id)) ||
                        Boolean(screenRelayFramesRef.current.get(enlargedStudent.peer_id)))
                        ? 'bg-cyan-600 text-white border-cyan-600'
                        : 'bg-secondary text-foreground border-border hover:bg-secondary/80'
                    }`}
                  >
                    <Monitor className="w-4 h-4" />
                    <span>
                      {(screenStatusByPeer[enlargedStudent.peer_id] === 'sharing' ||
                        Boolean(remoteScreenStreamsRef.current.get(enlargedStudent.peer_id)) ||
                        Boolean(screenRelayFramesRef.current.get(enlargedStudent.peer_id)))
                        ? 'Stop Screen'
                        : screenStatusByPeer[enlargedStudent.peer_id] === 'requested'
                        ? 'Requested...'
                        : 'Request Screen'}
                    </span>
                  </button>
                )}

                {(Boolean(remoteScreenStreamsRef.current.get(enlargedStudent.peer_id)) ||
                  Boolean(screenRelayFramesRef.current.get(enlargedStudent.peer_id))) && (
                  <div className="flex items-center bg-background border border-border rounded-lg p-0.5 text-[11px] font-mono">
                    <button
                      type="button"
                      onClick={() => setViewModeByPeer((prev) => ({ ...prev, [enlargedStudent.peer_id]: 'camera' }))}
                      className={`px-2 py-1 rounded transition-colors ${
                        (viewModeByPeer[enlargedStudent.peer_id] || 'camera') === 'camera'
                          ? 'bg-primary text-white font-bold'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      Camera
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewModeByPeer((prev) => ({ ...prev, [enlargedStudent.peer_id]: 'screen' }))}
                      className={`px-2 py-1 rounded transition-colors ${
                        viewModeByPeer[enlargedStudent.peer_id] === 'screen'
                          ? 'bg-cyan-600 text-white font-bold'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      Screen
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => handleToggleAudio(enlargedStudent.candidate_id || enlargedStudent.id)}
                  className={`px-3 py-1.5 text-xs font-bold rounded-lg border transition-colors flex items-center space-x-1.5 ${
                    activeListeningStudentId === (enlargedStudent.candidate_id || enlargedStudent.id)
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-secondary text-foreground border-border hover:bg-secondary/80'
                  }`}
                >
                  <Volume2 className="w-4 h-4" />
                  <span>
                    {activeListeningStudentId === (enlargedStudent.candidate_id || enlargedStudent.id)
                      ? 'Listening to Audio'
                      : 'Listen Audio'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setEnlargedStudent(null)}
                  className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Video Viewport (Explicit definite height + Zoom Out/In transform) */}
            <div className={`relative w-full h-[60vh] min-h-[260px] bg-black flex items-center justify-center p-2 ${enlargedZoom > 1 ? 'overflow-auto' : 'overflow-hidden'}`}>
              {(() => {
                const enlScreenStream = remoteScreenStreamsRef.current.get(enlargedStudent.peer_id);
                const enlScreenRelay = screenRelayFramesRef.current.get(enlargedStudent.peer_id);
                const enlHasScreen = Boolean(enlScreenStream || enlScreenRelay);
                const enlView =
                  viewModeByPeer[enlargedStudent.peer_id] === 'screen' && enlHasScreen ? 'screen' : 'camera';

                const mediaStyle: React.CSSProperties = {
                  maxWidth: '100%',
                  maxHeight: '100%',
                  width: '100%',
                  height: '100%',
                  objectFit: 'contain',
                  transform: `scale(${enlargedZoom})`,
                  transformOrigin: 'center center',
                  transition: 'transform 150ms ease-out',
                };

                if (enlView === 'screen') {
                  const enlScreenTrack = enlScreenStream?.getVideoTracks()[0];
                  const enlTrackLive = Boolean(
                    enlScreenTrack && enlScreenTrack.readyState === 'live' && !enlScreenTrack.muted,
                  );
                  const enlScreenPlaying = enlTrackLive && screenReadyPeersRef.current.has(enlargedStudent.peer_id);
                  return (
                    <div className="relative w-full h-full flex items-center justify-center">
                      {enlScreenRelay && (
                        <img
                          src={enlScreenRelay}
                          alt={`${enlargedStudent.candidate_name} desktop screen`}
                          style={mediaStyle}
                          className="absolute inset-0"
                        />
                      )}
                      {enlScreenStream && enlScreenStream.getVideoTracks().length > 0 && (
                        <video
                          ref={(el) => {
                            if (el && enlScreenStream && el.srcObject !== enlScreenStream) {
                              el.srcObject = enlScreenStream;
                              el.muted = true;
                              el.playsInline = true;
                              el.autoplay = true;
                              el.play().catch(() => {});
                            }
                          }}
                          onLoadedData={(e) => {
                            if ((e.currentTarget as HTMLVideoElement).videoWidth > 0) {
                              screenReadyPeersRef.current.add(enlargedStudent.peer_id);
                              setStreamVersion((v) => v + 1);
                            }
                          }}
                          onPlaying={(e) => {
                            if ((e.currentTarget as HTMLVideoElement).videoWidth > 0) {
                              screenReadyPeersRef.current.add(enlargedStudent.peer_id);
                              setStreamVersion((v) => v + 1);
                            }
                          }}
                          autoPlay
                          playsInline
                          muted={true}
                          style={mediaStyle}
                          className={`relative z-10 ${enlScreenPlaying ? 'opacity-100' : 'opacity-0'}`}
                        />
                      )}
                    </div>
                  );
                }

                const enlStream = remoteStreamsRef.current.get(enlargedStudent.peer_id);
                const enlHasVideo = Boolean(enlStream && enlStream.getVideoTracks().length > 0);
                const enlPlaying = videoReadyPeersRef.current.has(enlargedStudent.peer_id);
                const enlRelay = relayFramesRef.current.get(enlargedStudent.peer_id);
                if (enlargedStudent.camera_status !== 'Connected') {
                  return (
                    <div className="text-center space-y-2 p-6">
                      <CameraOff className="w-12 h-12 text-amber-500 mx-auto animate-pulse" />
                      <p className="text-sm font-bold text-white">Camera Disconnected</p>
                      <p className="text-xs text-muted-foreground">
                        Candidate video track is currently unavailable or interrupted.
                      </p>
                    </div>
                  );
                }
                return (
                  <div className="relative w-full h-full flex items-center justify-center">
                    {enlHasVideo && (
                      <video
                        ref={(el) => {
                          if (el && enlStream && el.srcObject !== enlStream) {
                            el.srcObject = enlStream;
                            el.muted = true;
                            el.playsInline = true;
                            el.autoplay = true;
                            el.play().catch(() => {});
                          }
                        }}
                        onLoadedData={(e) => {
                          if ((e.currentTarget as HTMLVideoElement).videoWidth > 0) {
                            videoReadyPeersRef.current.add(enlargedStudent.peer_id);
                            setStreamVersion((v) => v + 1);
                          }
                        }}
                        onPlaying={(e) => {
                          if ((e.currentTarget as HTMLVideoElement).videoWidth > 0) {
                            videoReadyPeersRef.current.add(enlargedStudent.peer_id);
                            setStreamVersion((v) => v + 1);
                          }
                        }}
                        autoPlay
                        playsInline
                        muted={true}
                        style={mediaStyle}
                        className={enlPlaying ? 'opacity-100' : 'opacity-0'}
                      />
                    )}
                    {!enlPlaying && enlRelay && (
                      <img
                        src={enlRelay}
                        alt={enlargedStudent.candidate_name}
                        style={mediaStyle}
                      />
                    )}
                    {!enlPlaying && !enlRelay && (
                      <div className="text-center space-y-2 p-6">
                        <Camera className="w-12 h-12 text-emerald-400 mx-auto animate-pulse" />
                        <p className="text-sm font-bold text-white">Camera Connected</p>
                        <p className="text-xs text-muted-foreground">
                          Establishing live WebRTC video stream...
                        </p>
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>

            {/* Telemetry Footer */}
            <div className="shrink-0 p-4 border-t border-border grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono">
              <div>
                <span className="text-muted-foreground block">Camera</span>
                <span className="font-bold text-emerald-500">{enlargedStudent.camera_status}</span>
              </div>
              <div>
                <span className="text-muted-foreground block">Microphone</span>
                <span className="font-bold text-emerald-500">{enlargedStudent.microphone_status}</span>
              </div>
              <div>
                <span className="text-muted-foreground block">Input Signal</span>
                <span className="font-bold text-primary">{enlargedStudent.audio_level}</span>
              </div>
              <div>
                <span className="text-muted-foreground block">Network Quality</span>
                <span className="font-bold text-foreground">{enlargedStudent.network_quality}</span>
              </div>
            </div>
          </div>
        </div>,
          document.body
        )}

      {/* ------------------------------------------------------------- */}
      {/* Two-Way Communication Modal (Section 11) */}
      {/* ------------------------------------------------------------- */}
      {commTargetStudent &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="fixed inset-0 z-[100] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-xl shadow-xl w-full max-w-md overflow-hidden">
            <div className="flex items-center justify-between p-4 border-b border-border bg-muted/40">
              <div className="flex items-center space-x-2">
                <MessageSquare className="w-5 h-5 text-primary" />
                <h3 className="text-sm font-bold text-foreground">
                  Message {commTargetStudent.candidate_name}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setCommTargetStudent(null)}
                className="p-1 rounded-lg text-muted-foreground hover:text-foreground"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSendCommunication} className="p-4 space-y-4">
              <div>
                <label className="text-xs font-semibold text-foreground block mb-1">
                  Communication Category
                </label>
                <select
                  value={commType}
                  onChange={(e) => setCommType(e.target.value)}
                  className="w-full text-xs p-2.5 rounded-lg bg-background border border-border text-foreground"
                >
                  <option value="instruction">General Examination Instruction</option>
                  <option value="warning">Security Warning Notice</option>
                  <option value="request_verification">Request Device Verification</option>
                  <option value="restore_camera">Ask Student to Restore Camera</option>
                  <option value="restore_mic">Ask Student to Restore Microphone</option>
                </select>
              </div>

              <div>
                <label className="text-xs font-semibold text-foreground block mb-1">
                  Message Content
                </label>
                <textarea
                  value={commMessage}
                  onChange={(e) => setCommMessage(e.target.value)}
                  placeholder="Enter message for candidate..."
                  rows={4}
                  required
                  className="w-full text-xs p-2.5 rounded-lg bg-background border border-border text-foreground resize-none focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>

              {commSuccess && (
                <div className="p-2.5 bg-emerald-500/10 border border-emerald-500/30 rounded-lg text-xs text-emerald-600 dark:text-emerald-400 flex items-center space-x-1.5">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{commSuccess}</span>
                </div>
              )}

              <div className="flex items-center justify-end space-x-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCommTargetStudent(null)}
                  className="px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={commSubmitting || !commMessage.trim()}
                  className="px-4 py-2 bg-primary hover:bg-primary/90 text-white rounded-lg text-xs font-bold transition-all flex items-center space-x-1.5 disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{commSubmitting ? 'Sending...' : 'Send Message'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>,
          document.body
        )}
    </div>
  );
}
