'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { resolveIceServers } from '@/lib/webrtcIce';
import { withJitter } from '@/hooks/useVisibilityPolling';
import {
  Camera,
  CameraOff,
  Mic,
  MicOff,
  Eye,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  ShieldCheck,
  Volume2,
  Sun,
  UserCheck,
  Minimize2,
  Maximize2,
  Monitor,
  MonitorOff,
} from 'lucide-react';
import {
  aiProctoringService,
  ProctoringPolicy,
  ProctoringSignal,
  FrameAnalysisResult,
  AudioAnalysisResult,
} from '@/services/aiProctoringService';
import { monitoringService, WebRTCSignalMessage } from '@/services/monitoringService';
import { recordingService } from '@/services/recordingService';

interface LiveProctoringMonitorProps {
  attemptId: string;
  quizId?: string;
  policy: ProctoringPolicy & {
    screen_share_enabled?: boolean;
    recording_storage_enabled?: boolean;
    webcam_recording_enabled?: boolean;
    microphone_recording_enabled?: boolean;
    recording_quality?: string;
  };
  sessionId?: string | null;
  isAccommodated?: boolean;
  studentToken?: string;
}

export function LiveProctoringMonitor({
  attemptId,
  quizId,
  policy,
  sessionId: initialSessionId,
  isAccommodated = false,
  studentToken,
}: LiveProctoringMonitorProps) {
  const webcamRequired = Boolean(
    policy.webcam_monitoring_enabled ||
      policy.webcam_permission_required ||
      policy.webcam_recording_enabled ||
      policy.proctoring_mandatory,
  );
  const micRequired = Boolean(
    policy.microphone_monitoring_enabled ||
      policy.microphone_permission_required ||
      policy.microphone_recording_enabled ||
      policy.proctoring_mandatory,
  );
  const screenSharePolicyEnabled = Boolean(policy.screen_share_enabled);
  const proctoringActive = webcamRequired || micRequired || screenSharePolicyEnabled;

  const [sessionId, setSessionId] = useState<string | null>(initialSessionId || null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [mediaInitialized, setMediaInitialized] = useState<boolean>(false);
  const [mediaRetryCounter, setMediaRetryCounter] = useState<number>(0);
  const [isMinimized, setIsMinimized] = useState<boolean>(true); // start minimized as a gentle pill
  const [cameraActive, setCameraActive] = useState<boolean>(false);
  const [micActive, setMicActive] = useState<boolean>(false);

  // Desktop Screen Share States (Mobile remains strictly camera-only)
  const [isMobileDevice, setIsMobileDevice] = useState<boolean>(false);
  const [screenShareSupported, setScreenShareSupported] = useState<boolean>(false);
  const [screenSharingActive, setScreenSharingActive] = useState<boolean>(false);
  const [screenRequestFromPeer, setScreenRequestFromPeer] = useState<string | null>(null);
  const [screenPolicyDismissed, setScreenPolicyDismissed] = useState<boolean>(false);
  const [screenShareError, setScreenShareError] = useState<string | null>(null);

  // Live Analysis States
  const [faceInView, setFaceInView] = useState<boolean>(true);
  const [multipleFaces, setMultipleFaces] = useState<boolean>(false);
  const [lighting, setLighting] = useState<'good' | 'fair' | 'poor'>('good');
  const [headState, setHeadState] = useState<'facing_screen' | 'turned_away' | 'looking_down' | 'looking_up'>('facing_screen');
  const [audioLevel, setAudioLevel] = useState<number>(0);
  const [gentleTip, setGentleTip] = useState<string | null>(null);

  // Phase 32 Recording States
  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [recordingDurationSeconds, setRecordingDurationSeconds] = useState<number>(0);
  const recordingIdRef = useRef<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<NodeJS.Timeout | null>(null);

  const formatRecDuration = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  // References
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const captureVideoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const screenCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const screenCaptureVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const screenPeerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const screenPendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const activeInvigilatorPeersRef = useRef<Set<string>>(new Set());
  const scheduleSignalFlushRef = useRef<((delayMs?: number) => void) | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const loopIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const pendingSignalsRef = useRef<ProctoringSignal[]>([]);
  const consecutiveAbsentRef = useRef<number>(0);

  const stopAllMediaHardware = useCallback((notifyOffline = true) => {
    if (loopIntervalRef.current) {
      clearInterval(loopIntervalRef.current);
      loopIntervalRef.current = null;
    }
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {}
    }
    peerConnectionsRef.current.forEach((pc) => {
      try {
        pc.getSenders().forEach((s) => {
          try {
            s.track?.stop();
          } catch {}
        });
        pc.close();
      } catch {}
    });
    peerConnectionsRef.current.clear();

    screenPeerConnectionsRef.current.forEach((pc) => {
      try {
        pc.close();
      } catch {}
    });
    screenPeerConnectionsRef.current.clear();

    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      screenStreamRef.current = null;
    }
    if (screenCaptureVideoRef.current) {
      screenCaptureVideoRef.current.srcObject = null;
    }
    setScreenSharingActive(false);
    setScreenRequestFromPeer(null);

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
      audioContextRef.current.close().catch(() => {});
    }
    setStream(null);
    setCameraActive(false);
    setMicActive(false);

    if (notifyOffline && mediaSessionTokenRef.current) {
      const tok = mediaSessionTokenRef.current;
      mediaSessionTokenRef.current = null;
      monitoringService
        .reportMediaEvent(tok, {
          event_type: 'CAMERA_DISCONNECTED',
          new_status: 'Disconnected',
          details: { reason: 'examination_finished' },
          severity: 'info',
        })
        .catch(() => {});
      monitoringService
        .reportMediaEvent(tok, {
          event_type: 'MICROPHONE_DISCONNECTED',
          new_status: 'Disconnected',
          details: { reason: 'examination_finished' },
          severity: 'info',
        })
        .catch(() => {});
    }
  }, []);

  // Phase 31 Live WebRTC Streaming Refs
  const mediaSessionTokenRef = useRef<string | null>(null);
  const studentPeerIdRef = useRef<string>(`student-peer-${attemptId.slice(0, 8)}-${Math.random().toString(36).substring(2, 7)}`);
  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const iceServersRef = useRef<RTCIceServer[] | null>(null);
  const outgoingWebRTCSignalsRef = useRef<WebRTCSignalMessage[]>([]);

  // Detect Desktop vs Mobile platform for optional screen-share capability (mobile stays camera-only)
  useEffect(() => {
    if (typeof navigator === 'undefined') return;
    const ua = navigator.userAgent || '';
    const uaDataMobile = (navigator as any).userAgentData?.mobile === true;
    const isTouchMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua);
    const mobile = Boolean(uaDataMobile || isTouchMobile);
    const hasDisplayMedia =
      typeof navigator.mediaDevices !== 'undefined' &&
      typeof navigator.mediaDevices.getDisplayMedia === 'function';
    setIsMobileDevice(mobile);
    setScreenShareSupported(!mobile && hasDisplayMedia);
  }, []);

  const stopScreenShare = useCallback((notifyRemote = true) => {
    screenPeerConnectionsRef.current.forEach((pc) => {
      try {
        pc.close();
      } catch {}
    });
    screenPeerConnectionsRef.current.clear();
    screenPendingIceRef.current.clear();

    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => {
        try {
          t.onended = null;
          t.stop();
        } catch {}
      });
      screenStreamRef.current = null;
    }
    if (screenCaptureVideoRef.current) {
      screenCaptureVideoRef.current.srcObject = null;
    }

    setScreenSharingActive(false);
    setScreenRequestFromPeer(null);

    if (notifyRemote) {
      const peerId = studentPeerIdRef.current;
      activeInvigilatorPeersRef.current.forEach((invPeer) => {
        outgoingWebRTCSignalsRef.current.push({
          type: 'screen_status',
          sender_peer_id: peerId,
          target_peer_id: invPeer,
          metadata: { channel: 'screen', active: false },
        });
      });
      scheduleSignalFlushRef.current?.(100);
      if (mediaSessionTokenRef.current) {
        monitoringService
          .reportMediaEvent(mediaSessionTokenRef.current, {
            event_type: 'SCREEN_SHARE_STOPPED',
            new_status: 'Stopped',
            details: { device_platform: isMobileDevice ? 'mobile' : 'desktop', screen_share_supported: screenShareSupported },
            severity: 'info',
          })
          .catch(() => {});
      }
    }
  }, [isMobileDevice, screenShareSupported]);

  const sendScreenOfferToPeer = useCallback(async (targetPeerId: string, activeDisplayStream: MediaStream) => {
    const peerId = studentPeerIdRef.current;
    const existingPc = screenPeerConnectionsRef.current.get(targetPeerId);
    if (
      existingPc &&
      existingPc.iceConnectionState !== 'failed' &&
      existingPc.iceConnectionState !== 'closed' &&
      existingPc.iceConnectionState !== 'disconnected'
    ) {
      return;
    }
    try {
      if (existingPc) {
        try {
          existingPc.close();
        } catch {}
        screenPeerConnectionsRef.current.delete(targetPeerId);
      }
      screenPendingIceRef.current.delete(targetPeerId);

      const pc = new RTCPeerConnection({ iceServers: resolveIceServers(iceServersRef.current) });
      screenPeerConnectionsRef.current.set(targetPeerId, pc);

      activeDisplayStream.getVideoTracks().forEach((track) => {
        if ('contentHint' in track) {
          try {
            track.contentHint = 'detail';
          } catch {}
        }
        const sender = pc.addTrack(track, activeDisplayStream);
        if (typeof sender.getParameters === 'function') {
          try {
            const params = sender.getParameters();
            if (!params.encodings || params.encodings.length === 0) {
              params.encodings = [{}];
            }
            params.encodings[0].maxBitrate = 750_000;
            params.encodings[0].maxFramerate = 8;
            params.degradationPreference = 'maintain-resolution';
            sender.setParameters(params).catch(() => {});
          } catch {}
        }
      });

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          outgoingWebRTCSignalsRef.current.push({
            type: 'candidate',
            sender_peer_id: peerId,
            target_peer_id: targetPeerId,
            candidate: ev.candidate.toJSON() as Record<string, any>,
            metadata: { channel: 'screen' },
          });
          scheduleSignalFlushRef.current?.(150);
        }
      };

      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed') {
          screenPeerConnectionsRef.current.delete(targetPeerId);
        }
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      outgoingWebRTCSignalsRef.current.push({
        type: 'offer',
        sender_peer_id: peerId,
        target_peer_id: targetPeerId,
        sdp: offer.sdp,
        metadata: { channel: 'screen' },
      });
      scheduleSignalFlushRef.current?.(100);
    } catch (e) {
      console.warn('Screen WebRTC offer warning:', e);
    }
  }, []);

  const handleStartScreenShare = useCallback(async () => {
    if (isMobileDevice || !screenShareSupported) return;
    setScreenShareError(null);
    try {
      (window as any).__qvAuthorizedProctorScreenShare = true;
      let displayStream: MediaStream;
      try {
      displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: 5, max: 10 },
          width: { ideal: 1280, max: 1920 },
          height: { ideal: 720, max: 1080 },
        },
        audio: false,
      });
      } finally {
        (window as any).__qvAuthorizedProctorScreenShare = false;
      }

      const screenTrack = displayStream.getVideoTracks()[0];
      if (screenTrack) {
        screenTrack.onended = () => {
          stopScreenShare(true);
        };
      }

      screenStreamRef.current = displayStream;
      if (screenCaptureVideoRef.current) {
        screenCaptureVideoRef.current.srcObject = displayStream;
        screenCaptureVideoRef.current.play().catch(() => {});
      }
      setScreenSharingActive(true);
      setScreenRequestFromPeer(null);

      if (mediaSessionTokenRef.current) {
        monitoringService
          .reportMediaEvent(mediaSessionTokenRef.current, {
            event_type: 'SCREEN_SHARE_STARTED',
            new_status: 'Sharing',
            details: { device_platform: 'desktop', screen_share_supported: true, max_fps: 5, max_bitrate_kbps: 200 },
            severity: 'info',
          })
          .catch(() => {});
      }

      const targets = new Set<string>(activeInvigilatorPeersRef.current);
      if (screenRequestFromPeer) targets.add(screenRequestFromPeer);
      targets.forEach((invPeer) => {
        outgoingWebRTCSignalsRef.current.push({
          type: 'screen_status',
          sender_peer_id: studentPeerIdRef.current,
          target_peer_id: invPeer,
          metadata: { channel: 'screen', active: true },
        });
        sendScreenOfferToPeer(invPeer, displayStream);
      });
      scheduleSignalFlushRef.current?.(80);
    } catch (err: any) {
      setScreenShareError(err?.name === 'NotAllowedError' ? 'Screen share prompt dismissed.' : 'Unable to start screen share.');
      if (screenRequestFromPeer) {
        outgoingWebRTCSignalsRef.current.push({
          type: 'screen_status',
          sender_peer_id: studentPeerIdRef.current,
          target_peer_id: screenRequestFromPeer,
          metadata: { channel: 'screen', active: false, declined: true },
        });
        scheduleSignalFlushRef.current?.(80);
      }
      setScreenRequestFromPeer(null);
      if (mediaSessionTokenRef.current) {
        monitoringService
          .reportMediaEvent(mediaSessionTokenRef.current, {
            event_type: 'SCREEN_SHARE_DECLINED',
            new_status: 'Idle',
            details: { reason: err?.name || 'declined' },
            severity: 'info',
          })
          .catch(() => {});
      }
    }
  }, [isMobileDevice, screenShareSupported, screenRequestFromPeer, sendScreenOfferToPeer, stopScreenShare]);

  const handleDeclineScreenRequest = useCallback(() => {
    if (screenRequestFromPeer) {
      outgoingWebRTCSignalsRef.current.push({
        type: 'screen_status',
        sender_peer_id: studentPeerIdRef.current,
        target_peer_id: screenRequestFromPeer,
        metadata: { channel: 'screen', active: false, declined: true },
      });
      scheduleSignalFlushRef.current?.(80);
    }
    setScreenRequestFromPeer(null);
    setScreenPolicyDismissed(true);
    if (mediaSessionTokenRef.current) {
      monitoringService
        .reportMediaEvent(mediaSessionTokenRef.current, {
          event_type: 'SCREEN_SHARE_DECLINED',
          new_status: 'Idle',
          details: { reason: 'candidate_declined' },
          severity: 'info',
        })
        .catch(() => {});
    }
  }, [screenRequestFromPeer]);

  // 1. Session Initialization if not provided via props
  useEffect(() => {
    if (!proctoringActive || initialSessionId) {
      if (initialSessionId) setSessionId(initialSessionId);
      return;
    }

    let isMounted = true;
    async function initSession() {
      try {
        const sess = await aiProctoringService.initializeSession(attemptId, {
          camera_status: webcamRequired ? 'initializing' : 'disabled',
          microphone_status: micRequired ? 'initializing' : 'disabled',
          is_accommodated_exempt: isAccommodated,
          recording_consent_given: true,
        });
        if (isMounted && sess.id) {
          setSessionId(sess.id);
        }
      } catch (e) {
        console.warn('Proctoring session initialization deferred:', e);
      }
    }

    initSession();
    return () => {
      isMounted = false;
    };
  }, [attemptId, initialSessionId, policy, isAccommodated, proctoringActive]);

  // 2. Acquire media streams (with resilient single-device fallback)
  useEffect(() => {
    if (!proctoringActive) return;
    if (!webcamRequired && !micRequired) {
      setMediaInitialized(true);
      return;
    }
    let isMounted = true;
    let activeStream: MediaStream | null = null;

    const isMobileEnv =
      typeof navigator !== 'undefined' &&
      ((navigator as any).userAgentData?.mobile === true ||
        /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent || ''));

    async function acquireStreamWithFallback(): Promise<MediaStream | null> {
      const videoConstraint: MediaTrackConstraints | boolean = webcamRequired
        ? isMobileEnv
          ? {
              facingMode: 'user',
              width: { ideal: 480, max: 640 },
              height: { ideal: 360, max: 480 },
              frameRate: { ideal: 15, max: 24 },
            }
          : {
              facingMode: 'user',
              width: { ideal: 960, max: 1280 },
              height: { ideal: 540, max: 720 },
              frameRate: { ideal: 20, max: 24 },
            }
        : false;
      const audioConstraint: MediaTrackConstraints | boolean = micRequired
        ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        : false;

      try {
        return await navigator.mediaDevices.getUserMedia({
          video: videoConstraint,
          audio: audioConstraint,
        });
      } catch (err) {
        // Fallback: if one hardware device (cam or mic) fails/missing, still capture the other
        if (webcamRequired && micRequired) {
          const combined = new MediaStream();
          if (webcamRequired) {
            try {
              const vStream = await navigator.mediaDevices.getUserMedia({ video: videoConstraint, audio: false });
              vStream.getVideoTracks().forEach((t) => combined.addTrack(t));
            } catch {}
          }
          if (micRequired) {
            try {
              const aStream = await navigator.mediaDevices.getUserMedia({ video: false, audio: true });
              aStream.getAudioTracks().forEach((t) => combined.addTrack(t));
            } catch {}
          }
          if (combined.getTracks().length > 0) {
            return combined;
          }
        }
        throw err;
      }
    }

    async function startMedia() {
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          throw new Error('MediaDevices unavailable');
        }
        const media = await acquireStreamWithFallback();
        if (!media) {
          throw new Error('No media tracks captured');
        }
        if (!isMounted) {
          media.getTracks().forEach((t) => t.stop());
          return;
        }
        activeStream = media;
        streamRef.current = media;
        setStream(media);

        const videoTracks = media.getVideoTracks();
        const audioTracks = media.getAudioTracks();
        const hasCam = videoTracks.some((t) => t.readyState === 'live');
        const hasMic = audioTracks.some((t) => t.readyState === 'live');

        if (videoTracks.length > 0) {
          const vTrack = videoTracks[0];
          setCameraActive(hasCam);
          vTrack.onended = () => {
            setCameraActive(false);
            if (mediaSessionTokenRef.current) {
              monitoringService.reportMediaEvent(mediaSessionTokenRef.current, {
                event_type: 'CAMERA_TRACK_ENDED',
                new_status: 'Disconnected',
              }).catch(() => {});
            }
          };
          vTrack.onmute = () => {
            setCameraActive(false);
            if (mediaSessionTokenRef.current) {
              monitoringService.reportMediaEvent(mediaSessionTokenRef.current, {
                event_type: 'CAMERA_DISCONNECTED',
                new_status: 'Disconnected',
              }).catch(() => {});
            }
          };
          vTrack.onunmute = () => {
            setCameraActive(true);
            if (mediaSessionTokenRef.current) {
              monitoringService.reportMediaEvent(mediaSessionTokenRef.current, {
                event_type: 'CAMERA_DISCONNECTED',
                new_status: 'Connected',
              }).catch(() => {});
            }
          };
        } else {
          setCameraActive(false);
        }

        if (audioTracks.length > 0) {
          const aTrack = audioTracks[0];
          setMicActive(hasMic);
          aTrack.onended = () => {
            setMicActive(false);
            if (mediaSessionTokenRef.current) {
              monitoringService.reportMediaEvent(mediaSessionTokenRef.current, {
                event_type: 'MICROPHONE_TRACK_ENDED',
                new_status: 'Disconnected',
              }).catch(() => {});
            }
          };
          aTrack.onmute = () => {
            setMicActive(false);
            if (mediaSessionTokenRef.current) {
              monitoringService.reportMediaEvent(mediaSessionTokenRef.current, {
                event_type: 'MICROPHONE_DISCONNECTED',
                new_status: 'Disconnected',
              }).catch(() => {});
            }
          };
          aTrack.onunmute = () => {
            setMicActive(true);
            if (mediaSessionTokenRef.current) {
              monitoringService.reportMediaEvent(mediaSessionTokenRef.current, {
                event_type: 'MICROPHONE_DISCONNECTED',
                new_status: 'Connected',
              }).catch(() => {});
            }
          };
          try {
            const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
            const audioCtx = new AudioCtx();
            const source = audioCtx.createMediaStreamSource(media);
            const analyser = audioCtx.createAnalyser();
            analyser.fftSize = 128;
            source.connect(analyser);
            audioContextRef.current = audioCtx;
            analyserRef.current = analyser;
          } catch {}
        } else {
          setMicActive(false);
        }

        if (videoRef.current) {
          videoRef.current.srcObject = media;
          videoRef.current.play().catch(() => {});
        }
        if (captureVideoRef.current) {
          captureVideoRef.current.srcObject = media;
          captureVideoRef.current.play().catch(() => {});
        }

        // Sync live camera & microphone hardware state to ProctoringSession immediately
        if (attemptId) {
          aiProctoringService.initializeSession(attemptId, {
            camera_status: hasCam ? 'granted' : (webcamRequired ? 'denied' : 'disabled'),
            microphone_status: hasMic ? 'granted' : (micRequired ? 'denied' : 'disabled'),
            camera_label: videoTracks[0]?.label || undefined,
            microphone_label: audioTracks[0]?.label || undefined,
            is_accommodated_exempt: isAccommodated,
            recording_consent_given: true,
          }).then((sess) => {
            if (isMounted && sess?.id && !sessionId) {
              setSessionId(sess.id);
            }
          }).catch(() => {});
        }
      } catch (err: any) {
        console.warn('Live proctoring media access:', err?.name || err?.message);
        setCameraActive(false);
        setMicActive(false);
        if (attemptId) {
          const errStatus = (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') ? 'denied' : 'unavailable';
          aiProctoringService.initializeSession(attemptId, {
            camera_status: webcamRequired ? errStatus : 'disabled',
            microphone_status: micRequired ? errStatus : 'disabled',
            is_accommodated_exempt: isAccommodated,
          }).catch(() => {});
        }
      } finally {
        if (isMounted) {
          setMediaInitialized(true);
        }
      }
    }

    startMedia();

    const handleStopEvent = () => stopAllMediaHardware(true);
    window.addEventListener('pagehide', handleStopEvent);
    window.addEventListener('qv:stop-exam-media', handleStopEvent);

    return () => {
      isMounted = false;
      window.removeEventListener('pagehide', handleStopEvent);
      window.removeEventListener('qv:stop-exam-media', handleStopEvent);
      if (activeStream) {
        activeStream.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch {}
        });
      }
      stopAllMediaHardware(true);
    };
  }, [attemptId, webcamRequired, micRequired, isAccommodated, proctoringActive, mediaRetryCounter, stopAllMediaHardware]);

  // 2.1. Phase 32: Candidate Stream Recording & Private Storage
  useEffect(() => {
    if (!policy.recording_storage_enabled || !stream || !studentToken) {
      return;
    }

    let isMounted = true;
    recordedChunksRef.current = [];

    let mimeType = 'video/webm;codecs=vp8,opus';
    if (typeof MediaRecorder !== 'undefined' && !MediaRecorder.isTypeSupported(mimeType)) {
      if (MediaRecorder.isTypeSupported('video/webm')) {
        mimeType = 'video/webm';
      } else if (MediaRecorder.isTypeSupported('video/mp4')) {
        mimeType = 'video/mp4';
      } else {
        mimeType = '';
      }
    }

    let recorder: MediaRecorder | null = null;
    let localSeconds = 0;
    let uploadTriggered = false;
    let startRecordingPromise: Promise<void> | null = null;
    recordedChunksRef.current = [];
    recordingIdRef.current = null;

    const finalizeAndUpload = async () => {
      if (uploadTriggered) return;
      uploadTriggered = true;

      if (startRecordingPromise) {
        try {
          await startRecordingPromise;
        } catch {}
      }

      const currentRecId = recordingIdRef.current;
      if (currentRecId && studentToken && recordedChunksRef.current.length > 0) {
        const chunks = [...recordedChunksRef.current];
        recordedChunksRef.current = [];
        const fullBlob = new Blob(chunks, { type: mimeType || 'video/webm' });
        await recordingService.uploadRecording(studentToken, currentRecId, fullBlob, localSeconds, 0, true);
        await recordingService.stopRecording(studentToken, { reason: 'submission' });
      }
    };

    try {
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) {
          recordedChunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        finalizeAndUpload().catch((err) => {
          console.warn('Exam recording upload warning (non-punitive):', err);
        });
      };

      recorder.onstart = () => {
        if (!isMounted) return;
        setIsRecording(true);
        recordingTimerRef.current = setInterval(() => {
          localSeconds += 1;
          setRecordingDurationSeconds((prev) => prev + 1);
        }, 1000);

        startRecordingPromise = (async () => {
          try {
            const recItem = await recordingService.startRecording(studentToken, {
              webcam_recorded: Boolean(policy.webcam_recording_enabled),
              microphone_recorded: Boolean(policy.microphone_recording_enabled),
              recording_quality: policy.recording_quality || 'standard',
            });
            recordingIdRef.current = recItem?.id || (recItem as any)?.recording_id || null;
          } catch (e) {
            console.warn('Candidate startRecording deferred:', e);
          }
        })();
      };

      recorder.start(5000);
    } catch (e) {
      console.warn('MediaRecorder initialization failed:', e);
    }

    return () => {
      isMounted = false;
      if (recordingTimerRef.current) {
        clearInterval(recordingTimerRef.current);
      }

      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {}
      } else {
        finalizeAndUpload().catch((err) => {
          console.warn('Exam recording upload warning (non-punitive):', err);
        });
      }
      setIsRecording(false);
    };
  }, [
    policy.recording_storage_enabled,
    policy.webcam_recording_enabled,
    policy.microphone_recording_enabled,
    policy.recording_quality,
    stream,
    studentToken,
  ]);

  // Connect video element when stream is ready
  useEffect(() => {
    if (videoRef.current && stream) {
      videoRef.current.srcObject = stream;
      videoRef.current.play().catch(() => {});
    }
    if (captureVideoRef.current && stream) {
      captureVideoRef.current.srcObject = stream;
      captureVideoRef.current.play().catch(() => {});
    }
  }, [stream, isMinimized]);

  // 2.2. Phase 31: Live WebRTC Media Session Registration, Signaling & Heartbeat
  useEffect(() => {
    if (!quizId || !studentToken || !mediaInitialized) return;

    let isMounted = true;
    const peerId = studentPeerIdRef.current;
    const pendingIceMap = new Map<string, RTCIceCandidateInit[]>();
    const activeInvigilatorPeers = new Set<string>();
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let pollSignalsFn: (() => Promise<void>) | null = null;
    let isPolling = false;
    let needsRepoll = false;
    let lastRelayFrameSentAt = 0;
    let lastScreenRelaySentAt = 0;
    let lastHandshakeActivityAt = Date.now();

    const captureVideoFrameDataUrl = async (
      vid: HTMLVideoElement | null,
      targetWidth = 640,
      quality = 0.78,
      targetCanvas?: HTMLCanvasElement | null,
      sourceStream?: MediaStream | null,
    ): Promise<string | null> => {
      try {
        const c = targetCanvas || canvasRef.current || document.createElement('canvas');
        const ctx = c.getContext('2d');
        if (!ctx) return null;

        // 1. Hardware track ImageCapture (works reliably on Android/Chrome even when minimized or occluded)
        const track = sourceStream?.getVideoTracks()?.[0];
        const ImageCaptureCtor = typeof window !== 'undefined' ? (window as any).ImageCapture : undefined;
        if (track && track.readyState === 'live' && typeof ImageCaptureCtor === 'function') {
          try {
            const ic = new ImageCaptureCtor(track);
            const bitmap: ImageBitmap = await ic.grabFrame();
            if (bitmap && bitmap.width > 0 && bitmap.height > 0) {
              const aspect = bitmap.height / bitmap.width;
              c.width = targetWidth;
              c.height = Math.max(180, Math.round(targetWidth * aspect));
              ctx.imageSmoothingEnabled = true;
              ctx.imageSmoothingQuality = 'high';
              ctx.drawImage(bitmap, 0, 0, c.width, c.height);
              bitmap.close?.();
              return c.toDataURL('image/jpeg', quality);
            }
            bitmap?.close?.();
          } catch {
            // Fall through to HTMLVideoElement capture
          }
        }

        // 2. HTMLVideoElement fallback (iOS Safari / Firefox)
        if (!vid) return null;
        if (vid.paused) {
          await vid.play().catch(() => {});
        }
        if (vid.readyState < 2 || !vid.videoWidth || !vid.videoHeight) return null;
        const aspect = vid.videoHeight / vid.videoWidth;
        c.width = targetWidth;
        c.height = Math.max(180, Math.round(targetWidth * aspect));
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(vid, 0, 0, c.width, c.height);
        return c.toDataURL('image/jpeg', quality);
      } catch {
        return null;
      }
    };

    const scheduleSignalFlush = (delayMs = 50) => {
      if (!isMounted || flushTimer || !pollSignalsFn) return;
      flushTimer = setTimeout(() => {
        flushTimer = null;
        if (isMounted && pollSignalsFn) {
          pollSignalsFn();
        }
      }, delayMs);
    };
    scheduleSignalFlushRef.current = scheduleSignalFlush;

    const createOfferForPeer = async (targetPeerId: string) => {
      activeInvigilatorPeers.add(targetPeerId);
      activeInvigilatorPeersRef.current.add(targetPeerId);
      try {
        const existing = peerConnectionsRef.current.get(targetPeerId);
        if (
          existing &&
          existing.iceConnectionState !== 'failed' &&
          existing.iceConnectionState !== 'closed' &&
          existing.iceConnectionState !== 'disconnected'
        ) {
          return;
        }
        if (existing) {
          existing.close();
          peerConnectionsRef.current.delete(targetPeerId);
        }
        pendingIceMap.delete(targetPeerId);

        const pc = new RTCPeerConnection({ iceServers: resolveIceServers(iceServersRef.current) });
        peerConnectionsRef.current.set(targetPeerId, pc);

        if (stream) {
          stream.getTracks().forEach((track) => {
            if (track.kind === 'video' && 'contentHint' in track) {
              try {
                track.contentHint = 'motion';
              } catch {}
            }
            const sender = pc.addTrack(track, stream);
            if (track.kind === 'video' && typeof sender.getParameters === 'function') {
              try {
                const params = sender.getParameters();
                if (!params.encodings || params.encodings.length === 0) {
                  params.encodings = [{}];
                }
                params.encodings[0].maxBitrate = isMobileDevice ? 350_000 : 750_000;
                params.encodings[0].maxFramerate = isMobileDevice ? 15 : 24;
                params.degradationPreference = isMobileDevice ? 'maintain-framerate' : 'maintain-resolution';
                sender.setParameters(params).catch(() => {});
              } catch {}
            }
          });
        }

        pc.onicecandidate = (ev) => {
          if (ev.candidate) {
            outgoingWebRTCSignalsRef.current.push({
              type: 'candidate',
              sender_peer_id: peerId,
              target_peer_id: targetPeerId,
              candidate: ev.candidate.toJSON() as Record<string, any>,
            });
            scheduleSignalFlush(50);
          }
        };

        pc.oniceconnectionstatechange = () => {
          if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed' || pc.iceConnectionState === 'disconnected') {
            lastHandshakeActivityAt = Date.now();
            if (pc.iceConnectionState !== 'disconnected') {
              peerConnectionsRef.current.delete(targetPeerId);
            }
            scheduleSignalFlush(80);
          }
        };

        lastHandshakeActivityAt = Date.now();
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        outgoingWebRTCSignalsRef.current.push({
          type: 'offer',
          sender_peer_id: peerId,
          target_peer_id: targetPeerId,
          sdp: offer.sdp,
        });
        scheduleSignalFlush(40);
      } catch (e) {
        console.warn('Student WebRTC offer creation warning:', e);
      }
    };

    const registerStudentMediaSession = async () => {
      let initialized = false;
      while (isMounted && !initialized) {
        try {
          const videoTrack = stream?.getVideoTracks()[0];
          const audioTrack = stream?.getAudioTracks()[0];
          const hasCam = Boolean(videoTrack && videoTrack.readyState === 'live');
          const hasMic = Boolean(audioTrack && audioTrack.readyState === 'live');
          const sess = await monitoringService.initMediaSession(studentToken, quizId, {
            peer_id: peerId,
            role: 'student',
            attempt_id: attemptId,
            camera_status: hasCam ? 'Connected' : 'Disconnected',
            microphone_status: hasMic ? 'Connected' : 'Disconnected',
            device_info: {
              camera_label: videoTrack?.label || undefined,
              microphone_label: audioTrack?.label || undefined,
              device_platform: isMobileDevice ? 'mobile' : 'desktop',
              screen_share_supported: screenShareSupported,
              screen_share_active: Boolean(screenStreamRef.current),
              screen_share_required: screenSharePolicyEnabled && !isMobileDevice && screenShareSupported,
            },
          });
          if (!isMounted) return false;
          mediaSessionTokenRef.current = sess.session_token;
          if (Array.isArray(sess.ice_servers) && sess.ice_servers.length > 0) {
            iceServersRef.current = sess.ice_servers;
          }
          initialized = true;
        } catch (e) {
          console.warn('Student live media session init retrying in 4s:', e);
          await new Promise((resolve) => setTimeout(resolve, 4000));
        }
      }
      return isMounted && initialized;
    };

    const startMediaSessionAndSignalLoop = async () => {
      const ok = await registerStudentMediaSession();
      if (!ok) return;

      const pollSignals = async () => {
        if (!isMounted) return;
        let sessTok = mediaSessionTokenRef.current;
        if (!sessTok) {
          await registerStudentMediaSession();
          sessTok = mediaSessionTokenRef.current;
          if (!sessTok || !isMounted) return;
        }
        if (isPolling) {
          needsRepoll = true;
          return;
        }
        isPolling = true;
        try {
          // Adaptive HTTPS frame relay fallback when an invigilator is active and WebRTC ICE has not connected yet
          const nowMs = Date.now();
          if (activeInvigilatorPeers.size > 0 && nowMs - lastRelayFrameSentAt >= 1200) {
            const anyIceConnected = Array.from(peerConnectionsRef.current.values()).some(
              (pc) => pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed',
            );
            if (!anyIceConnected) {
              const frameUrl = await captureVideoFrameDataUrl(
                captureVideoRef.current || videoRef.current,
                isMobileDevice ? 400 : 640,
                isMobileDevice ? 0.68 : 0.78,
                canvasRef.current,
                streamRef.current || stream,
              );
              const audioRms = analyserRef.current ? Math.round(aiProctoringService.analyzeAudioLevel(analyserRef.current).rmsLevel) : 0;
              if (frameUrl) {
                lastRelayFrameSentAt = nowMs;
                activeInvigilatorPeers.forEach((invPeer) => {
                  outgoingWebRTCSignalsRef.current.push({
                    type: 'ping',
                    sender_peer_id: peerId,
                    target_peer_id: invPeer,
                    metadata: { frame_data_url: frameUrl, audio_rms: audioRms },
                  });
                });
              }
            }
          }

          // Low-FPS fallback relay for desktop screen share when screen WebRTC ICE has not connected
          if (screenStreamRef.current && activeInvigilatorPeers.size > 0 && nowMs - lastScreenRelaySentAt >= 2500) {
            if (screenCaptureVideoRef.current && screenCaptureVideoRef.current.srcObject !== screenStreamRef.current) {
              screenCaptureVideoRef.current.srcObject = screenStreamRef.current;
              screenCaptureVideoRef.current.play().catch(() => {});
            }
            const anyScreenIceConnected = Array.from(screenPeerConnectionsRef.current.values()).some(
              (pc) => pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed',
            );
            if (!anyScreenIceConnected) {
              const screenFrameUrl = await captureVideoFrameDataUrl(
                screenCaptureVideoRef.current,
                800,
                0.72,
                screenCanvasRef.current,
                screenStreamRef.current,
              );
              if (screenFrameUrl) {
                lastScreenRelaySentAt = nowMs;
                activeInvigilatorPeers.forEach((invPeer) => {
                  outgoingWebRTCSignalsRef.current.push({
                    type: 'ping',
                    sender_peer_id: peerId,
                    target_peer_id: invPeer,
                    metadata: { channel: 'screen', frame_data_url: screenFrameUrl },
                  });
                });
              }
            }
          }

          const outgoing = outgoingWebRTCSignalsRef.current.splice(0);
          const resp = await monitoringService.sendWebRTCSignals(sessTok, outgoing);
          if (!isMounted) return;
          for (const sig of resp.signals || []) {
            const sender = sig.sender_peer_id;
            if (!sender) continue;
            const isScreenSignal = sig.metadata?.channel === 'screen';
            if (sig.type === 'screen_request') {
              activeInvigilatorPeers.add(sender);
              activeInvigilatorPeersRef.current.add(sender);
              if (isMobileDevice || !screenShareSupported) {
                outgoingWebRTCSignalsRef.current.push({
                  type: 'screen_status',
                  sender_peer_id: peerId,
                  target_peer_id: sender,
                  metadata: { channel: 'screen', active: false, unsupported_mobile: true },
                });
                scheduleSignalFlush(100);
              } else if (screenStreamRef.current) {
                await sendScreenOfferToPeer(sender, screenStreamRef.current);
              } else {
                setScreenRequestFromPeer(sender);
                setIsMinimized(false);
              }
            } else if (sig.type === 'screen_stop') {
              stopScreenShare(true);
            } else if (sig.type === 'join' && sig.metadata?.role === 'invigilator') {
              lastHandshakeActivityAt = Date.now();
              await createOfferForPeer(sender);
              // Push an immediate preview frame while WebRTC ICE finishes negotiating (crucial on mobile networks)
              if (nowMs - lastRelayFrameSentAt >= 1000) {
                const instantFrame = await captureVideoFrameDataUrl(
                  captureVideoRef.current || videoRef.current,
                  isMobileDevice ? 400 : 640,
                  isMobileDevice ? 0.68 : 0.78,
                  canvasRef.current,
                  streamRef.current || stream,
                );
                if (instantFrame) {
                  lastRelayFrameSentAt = Date.now();
                  outgoingWebRTCSignalsRef.current.push({
                    type: 'ping',
                    sender_peer_id: peerId,
                    target_peer_id: sender,
                    metadata: {
                      frame_data_url: instantFrame,
                      audio_rms: analyserRef.current
                        ? Math.round(aiProctoringService.analyzeAudioLevel(analyserRef.current).rmsLevel)
                        : 0,
                    },
                  });
                  scheduleSignalFlush(40);
                }
              }
              if (screenStreamRef.current) {
                await sendScreenOfferToPeer(sender, screenStreamRef.current);
              }
            } else if (sig.type === 'answer' && sig.sdp) {
              lastHandshakeActivityAt = Date.now();
              const pcMap = isScreenSignal ? screenPeerConnectionsRef.current : peerConnectionsRef.current;
              const iceMap = isScreenSignal ? screenPendingIceRef.current : pendingIceMap;
              const pc = pcMap.get(sender);
              if (pc && pc.signalingState !== 'stable') {
                await pc.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: sig.sdp }));
                const queued = iceMap.get(sender) || [];
                iceMap.delete(sender);
                for (const cand of queued) {
                  await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
                }
              }
            } else if (sig.type === 'candidate' && sig.candidate) {
              const cand = sig.candidate as RTCIceCandidateInit;
              const pcMap = isScreenSignal ? screenPeerConnectionsRef.current : peerConnectionsRef.current;
              const iceMap = isScreenSignal ? screenPendingIceRef.current : pendingIceMap;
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
            mediaSessionTokenRef.current = null;
          }
        } finally {
          isPolling = false;
          if (needsRepoll && isMounted) {
            needsRepoll = false;
            scheduleSignalFlush(80);
          }
        }
      };

      const getNextPollDelayMs = (): number => {
        if (outgoingWebRTCSignalsRef.current.length > 0) return 350;
        const pcs = Array.from(peerConnectionsRef.current.values());
        const anyChecking = pcs.some(
          (pc) => pc.iceConnectionState === 'new' || pc.iceConnectionState === 'checking',
        );
        const anyConnected = pcs.some(
          (pc) => pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed',
        );
        if (anyChecking || (!anyConnected && activeInvigilatorPeers.size > 0 && Date.now() - lastHandshakeActivityAt < 10000)) {
          return 450;
        }
        if (!anyConnected && activeInvigilatorPeers.size > 0) {
          return 1500;
        }
        return withJitter(10000);
      };

      const scheduleNextAdaptivePoll = () => {
        if (!isMounted) return;
        if (pollTimer) clearTimeout(pollTimer);
        pollTimer = setTimeout(async () => {
          await pollSignals();
          scheduleNextAdaptivePoll();
        }, getNextPollDelayMs());
      };

      pollSignalsFn = pollSignals;
      await pollSignals();
      scheduleNextAdaptivePoll();
      return () => {
        if (pollTimer) clearTimeout(pollTimer);
      };
    };

    let stopAdaptivePoll: (() => void) | undefined;
    startMediaSessionAndSignalLoop().then((stopFn) => {
      if (isMounted) stopAdaptivePoll = stopFn;
      else if (stopFn) stopFn();
    });

    return () => {
      isMounted = false;
      scheduleSignalFlushRef.current = null;
      if (flushTimer) clearTimeout(flushTimer);
      if (pollTimer) clearTimeout(pollTimer);
      if (stopAdaptivePoll) stopAdaptivePoll();
      peerConnectionsRef.current.forEach((pc) => pc.close());
      peerConnectionsRef.current.clear();
      screenPeerConnectionsRef.current.forEach((pc) => pc.close());
      screenPeerConnectionsRef.current.clear();
    };
  }, [quizId, studentToken, attemptId, stream, mediaInitialized, isMobileDevice, screenShareSupported, screenSharePolicyEnabled, sendScreenOfferToPeer, stopScreenShare]);

  // 3. Periodic On-Device Inference & Telemetry Dispatch Loop
  const performCycle = useCallback(async () => {
    if (!sessionId) return;

    let frameRes: FrameAnalysisResult = {
      faceDetected: true,
      faceCount: 1,
      lightingQuality: 'good',
      headPosition: 'facing_screen',
      confidence: 0.9,
    };

    let audioRes: AudioAnalysisResult = {
      rmsLevel: 0,
      isElevated: false,
      speechDetected: false,
    };

    const newSignals: ProctoringSignal[] = [];

    // Analyze Camera Frame if enabled
    if (policy.webcam_monitoring_enabled && videoRef.current && canvasRef.current) {
      frameRes = aiProctoringService.analyzeVideoFrame(videoRef.current, canvasRef.current);
      setFaceInView(frameRes.faceDetected);
      setMultipleFaces(frameRes.faceCount > 1);
      setLighting(frameRes.lightingQuality);
      setHeadState(frameRes.headPosition);

      if (!frameRes.faceDetected) {
        consecutiveAbsentRef.current += 1;
        if (consecutiveAbsentRef.current >= 2) {
          setGentleTip('Please keep your face positioned toward the camera.');
          newSignals.push({
            event_type: 'FACE_ABSENT',
            severity: consecutiveAbsentRef.current > 4 ? 'HIGH' : 'MEDIUM',
            confidence_score: frameRes.confidence,
            duration_seconds: policy.monitoring_interval_seconds || 8,
            details: { consecutive: consecutiveAbsentRef.current },
          });
        }
      } else {
        consecutiveAbsentRef.current = 0;
      }

      if (policy.multiple_person_detection && frameRes.faceCount > 1) {
        setGentleTip('Multiple faces detected. Please maintain an individual workspace.');
        newSignals.push({
          event_type: 'MULTIPLE_PERSON_DETECTED',
          severity: 'HIGH',
          confidence_score: 0.85,
          details: { detected_count: frameRes.faceCount },
        });
      }

      if (policy.head_position_detection && frameRes.headPosition !== 'facing_screen') {
        newSignals.push({
          event_type: 'HEAD_POSITION_ANOMALY',
          severity: 'LOW',
          confidence_score: frameRes.confidence,
          details: { position: frameRes.headPosition },
        });
      }

      if (frameRes.lightingQuality === 'poor') {
        newSignals.push({
          event_type: 'LIGHTING_POOR',
          severity: 'LOW',
          confidence_score: 0.8,
          details: { note: 'Low ambient luminance' },
        });
      }
    }

    // Analyze Microphone Level if enabled
    if (policy.microphone_monitoring_enabled && analyserRef.current) {
      audioRes = aiProctoringService.analyzeAudioLevel(analyserRef.current);
      setAudioLevel(audioRes.rmsLevel);

      if (policy.audio_anomaly_detection && audioRes.speechDetected) {
        setGentleTip('Speech or elevated sound detected. Please maintain quiet.');
        newSignals.push({
          event_type: 'AUDIO_SPEECH_DETECTED',
          severity: 'MEDIUM',
          confidence_score: 0.8,
          details: { rms_level: Math.round(audioRes.rmsLevel) },
        });
      }
    }

    // Clear gentle tip if candidate has normal posture
    if (frameRes.faceDetected && frameRes.faceCount === 1 && !audioRes.speechDetected) {
      setGentleTip(null);
    }

    // Accumulate and Dispatch Signals to Backend
    const batch = [...pendingSignalsRef.current, ...newSignals];
    pendingSignalsRef.current = [];

    try {
      await aiProctoringService.submitSignals(sessionId, {
        face_presence_state: frameRes.faceDetected ? 'PRESENT' : 'ABSENT',
        head_position_state: frameRes.headPosition.toUpperCase(),
        multiple_faces_detected: frameRes.faceCount > 1,
        audio_level_state: audioRes.speechDetected ? 'ELEVATED' : 'NORMAL',
        lighting_condition: frameRes.lightingQuality.toUpperCase(),
        signals: batch,
      });
    } catch {
      // Re-queue signals to send on subsequent cycle if network blip occurred
      pendingSignalsRef.current = [...pendingSignalsRef.current, ...batch];
    }
  }, [policy, sessionId]);

  // Start polling timer (15s default with ±20% jitter so candidates spread API traffic)
  useEffect(() => {
    const intervalSec = Math.max(8, policy.monitoring_interval_seconds || 15);
    const baseMs = intervalSec * 1000;
    let active = true;

    const scheduleNextCycle = () => {
      if (!active) return;
      loopIntervalRef.current = setTimeout(async () => {
        if (!active) return;
        await performCycle();
        scheduleNextCycle();
      }, withJitter(baseMs));
    };

    // Initial jittered check between 2.4s and 3.6s
    const initialTimer = setTimeout(async () => {
      if (!active) return;
      await performCycle();
      scheduleNextCycle();
    }, withJitter(3000));

    return () => {
      active = false;
      clearTimeout(initialTimer);
      if (loopIntervalRef.current) clearTimeout(loopIntervalRef.current);
    };
  }, [performCycle, policy.monitoring_interval_seconds]);

  if (!proctoringActive) {
    return null;
  }

  return (
    <>
      {/* Micro in-viewport video elements (avoid display:none / offscreen-0px so mobile browsers decode frames continuously) */}
      <video
        ref={captureVideoRef}
        autoPlay
        playsInline
        muted
        className="fixed bottom-1 right-1 w-2 h-2 opacity-[0.02] pointer-events-none z-0"
        aria-hidden="true"
      />
      <video
        ref={screenCaptureVideoRef}
        autoPlay
        playsInline
        muted
        className="fixed bottom-1 right-1 w-2 h-2 opacity-[0.02] pointer-events-none z-0"
        aria-hidden="true"
      />
      <canvas ref={canvasRef} className="hidden" aria-hidden="true" />
      <canvas ref={screenCanvasRef} className="hidden" aria-hidden="true" />

      {/* Floating Proctoring Interface (Bottom-Right, lifted above mobile bottom action dock) */}
      <div className="fixed bottom-[4.5rem] right-3 sm:right-4 lg:bottom-5 lg:right-5 z-40 select-none print:hidden max-w-[calc(100vw-1.5rem)] flex flex-col items-end gap-2">
        {/* Desktop Screen Share Request / Policy Banner (never shown on mobile; user-gesture prompt for getDisplayMedia) */}
        {(screenRequestFromPeer || (screenSharePolicyEnabled && !screenPolicyDismissed)) &&
          !screenSharingActive &&
          !isMobileDevice &&
          screenShareSupported && (
          <div className="w-[min(19rem,calc(100vw-1.5rem))] p-3 rounded-2xl bg-slate-900/95 border border-cyan-500/50 text-white shadow-2xl backdrop-blur-md space-y-2">
            <div className="flex items-start gap-2">
              <Monitor className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
              <div className="text-[11px] leading-snug">
                <p className="font-bold text-cyan-300">
                  {screenRequestFromPeer ? 'Screen Share Requested' : 'Desktop Screen Share Enabled'}
                </p>
                <p className="text-slate-300 mt-0.5">
                  {screenRequestFromPeer
                    ? 'Your invigilator requested an optional live view of your desktop screen (capped at 4 FPS).'
                    : 'Screen sharing is enabled for desktop candidates. Click Share Screen when ready (capped at 4 FPS).'}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={handleDeclineScreenRequest}
                className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              >
                Not Now
              </button>
              <button
                type="button"
                onClick={handleStartScreenShare}
                className="px-3 py-1 rounded-lg text-[11px] font-bold bg-cyan-600 hover:bg-cyan-500 text-white cursor-pointer"
              >
                Share Screen
              </button>
            </div>
          </div>
        )}
        {/* Minimized Pill Mode */}
        {isMinimized ? (
          <button
            type="button"
            onClick={() => setIsMinimized(false)}
            className="flex items-center gap-2 px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-full bg-slate-900/95 hover:bg-slate-800 text-white border border-slate-700/80 shadow-2xl backdrop-blur-md cursor-pointer transition-all hover:scale-105 active:scale-95"
            title="Click to view live proctoring preview"
          >
            <div className="relative flex items-center justify-center shrink-0">
              <span className={`w-2 h-2 sm:w-2.5 sm:h-2.5 rounded-full ${cameraActive ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'}`} />
            </div>

            <div className="flex items-center gap-1.5 text-[11px] sm:text-xs font-semibold">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span className="hidden xs:inline sm:inline">Proctoring</span>
              <span className="hidden md:inline text-slate-300 font-normal">Active</span>
            </div>

            {/* Status Icons */}
            <div className="flex items-center gap-1 text-[11px] text-slate-400 border-l border-slate-700 pl-2">
              {policy.webcam_monitoring_enabled && (
                cameraActive ? (
                  <Camera className="w-3 h-3 text-emerald-400" />
                ) : (
                  <CameraOff className="w-3 h-3 text-amber-400" />
                )
              )}
              {policy.microphone_monitoring_enabled && (
                micActive ? (
                  <Mic className="w-3 h-3 text-emerald-400" />
                ) : (
                  <MicOff className="w-3 h-3 text-amber-400" />
                )
              )}
              {screenSharingActive && (
                <Monitor className="w-3 h-3 text-cyan-400" />
              )}
            </div>

            {isRecording && (
              <div className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-400 border border-rose-500/30 text-[10px] font-mono font-bold animate-pulse">
                <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                <span>{formatRecDuration(recordingDurationSeconds)}</span>
              </div>
            )}

            <ChevronUp className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          </button>
        ) : (
          /* Expanded Card Preview Mode */
          <div className="w-[min(18rem,calc(100vw-1.5rem))] max-h-[calc(100dvh-7rem)] overflow-y-auto rounded-2xl bg-slate-900/95 border border-slate-700 shadow-2xl backdrop-blur-md text-white animate-in fade-in slide-in-from-bottom-2 duration-200">
            {/* Header */}
            <div className="flex items-center justify-between px-3.5 py-2.5 bg-slate-950/60 border-b border-slate-800">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                <span className="text-xs font-bold text-slate-200">Live AI Proctoring</span>
                {isRecording && (
                  <span className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-400 border border-rose-500/30 text-[9px] font-mono font-bold animate-pulse">
                    <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                    REC {formatRecDuration(recordingDurationSeconds)}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setIsMinimized(true)}
                className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition cursor-pointer"
                aria-label="Minimize preview"
              >
                <Minimize2 className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Video Preview Box */}
            {policy.webcam_monitoring_enabled && (
              <div className="relative aspect-video bg-black flex items-center justify-center overflow-hidden">
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  style={{ transform: 'scaleX(-1)' }} // Mirror view for natural feel
                  className="w-full h-full object-cover"
                />

                {/* Subtle Framing Guide */}
                <div className="absolute inset-4 border border-dashed border-white/20 rounded-xl pointer-events-none flex items-center justify-center">
                  <span className="text-[10px] text-white/40 font-mono tracking-widest uppercase">
                    Center Face
                  </span>
                </div>

                {/* Face Status Pill */}
                <div className="absolute top-2 left-2 flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-black/60 backdrop-blur-sm text-[10px] font-medium">
                  {faceInView ? (
                    <>
                      <UserCheck className="w-3 h-3 text-emerald-400" />
                      <span className="text-emerald-300">Face In View</span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="w-3 h-3 text-amber-400" />
                      <span className="text-amber-300">Face Out of View</span>
                    </>
                  )}
                </div>

                {/* Lighting Badge */}
                <div className="absolute top-2 right-2 flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-black/60 backdrop-blur-sm text-[10px] text-slate-300">
                  <Sun className="w-3 h-3 text-amber-400" />
                  <span className="capitalize">{lighting}</span>
                </div>
              </div>
            )}

            {/* Monitoring Badges & Audio Meter */}
            <div className="p-3 space-y-2.5 text-xs">
              {/* Mic Activity Meter */}
              {policy.microphone_monitoring_enabled && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span className="flex items-center gap-1">
                      <Volume2 className="w-3 h-3 text-cyan-400" />
                      <span>Audio Input</span>
                    </span>
                    <span className="font-mono text-[10px]">{Math.round(audioLevel)}%</span>
                  </div>
                  <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className={`h-full transition-all duration-150 ${audioLevel > 65 ? 'bg-amber-400' : 'bg-cyan-500'}`}
                      style={{ width: `${Math.min(100, audioLevel)}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Gentle Guidance Banner */}
              {gentleTip ? (
                <div className="p-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-[11px] flex items-start gap-1.5 leading-snug">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-400" />
                  <span>{gentleTip}</span>
                </div>
              ) : (
                <div className="p-2 rounded-xl bg-slate-800/60 border border-slate-700/60 text-slate-300 text-[11px] flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>Workspace normal • Signals nominal</span>
                </div>
              )}

              {/* Optional Desktop Screen Share Control (Hidden on Mobile Devices) */}
              {((webcamRequired && !cameraActive) || (micRequired && !micActive)) && (
                <button
                  type="button"
                  onClick={() => {
                    setMediaInitialized(false);
                    setMediaRetryCounter((c) => c + 1);
                  }}
                  className="w-full py-1.5 px-2.5 rounded-xl text-[11px] font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/40 hover:bg-amber-500/30 transition-colors cursor-pointer"
                >
                  Reconnect Camera / Microphone
                </button>
              )}

              {!isMobileDevice && screenShareSupported && (
                <div className="pt-1 space-y-1">
                  <button
                    type="button"
                    onClick={() => (screenSharingActive ? stopScreenShare(true) : handleStartScreenShare())}
                    className={`w-full py-1.5 px-2.5 rounded-xl text-[11px] font-semibold border transition-colors flex items-center justify-center gap-1.5 cursor-pointer ${
                      screenSharingActive
                        ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40 hover:bg-cyan-500/30'
                        : 'bg-slate-800/80 text-slate-300 border-slate-700 hover:bg-slate-800 hover:text-white'
                    }`}
                  >
                    {screenSharingActive ? (
                      <>
                        <MonitorOff className="w-3.5 h-3.5 text-cyan-400" />
                        <span>Stop Desktop Screen Share</span>
                      </>
                    ) : (
                      <>
                        <Monitor className="w-3.5 h-3.5 text-cyan-400" />
                        <span>Share Screen (Optional)</span>
                      </>
                    )}
                  </button>
                  {screenShareError && (
                    <p className="text-[10px] text-amber-300 text-center">{screenShareError}</p>
                  )}
                </div>
              )}

              {/* Accessibility Accommodations Notice */}
              {isAccommodated && (
                <div className="text-[10px] text-indigo-400 bg-indigo-500/10 px-2 py-1 rounded border border-indigo-500/20 text-center font-medium">
                  Verified Accessibility Accommodation Active
                </div>
              )}

              <p className="text-[9px] text-slate-500 text-center leading-tight">
                AI proctoring assists human invigilators and never automatically penalizes students.
              </p>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
