import {FormEvent, useMemo, useRef, useState} from 'react';
import {
  Check,
  Code2,
  Copy,
  ExternalLink,
  Globe,
  Mail,
  Send,
  ShieldCheck,
  User,
} from 'lucide-react';
import {apiFetch} from '../lib/apiClient';

type FeedbackCategory = 'Feature Request' | 'Feedback' | 'Bug Report' | 'Licensing';

const DEVELOPER_NAME = 'Justin Harris';
const DEVELOPER_EMAIL = 'jdharris7@cougars.ccis.edu';
const DEVELOPER_FACEBOOK_LABEL = 'facebook.com/jdhrrs';
const DEVELOPER_FACEBOOK_URL = 'https://facebook.com/jdhrrs';
const DEVELOPER_GITHUB_LABEL = 'github.com/jdhrrs';
const DEVELOPER_GITHUB_URL = 'https://github.com/jdhrrs';

const CATEGORIES: FeedbackCategory[] = [
  'Feature Request',
  'Feedback',
  'Bug Report',
  'Licensing',
];

const PROPRIETARY_LICENSE_TEXT = `PROPRIETARY LICENSE — ALL RIGHTS RESERVED

Copyright (c) 2026 ${DEVELOPER_NAME} (${DEVELOPER_EMAIL}).
All rights reserved.

This software, including its source code, architecture, user interface, documentation, and related assets, is the original creation and exclusive property of ${DEVELOPER_NAME}.

• Any use requires prior written approval from ${DEVELOPER_NAME}.
• No duplication, copying, cloning, redistribution, or republication of this code is permitted, in whole or in part.
• No modification, adaptation, or creation of derivative works is permitted without explicit written consent.

For permission or licensing inquiries, contact ${DEVELOPER_EMAIL}.`;

interface DeveloperPanelProps {
  companionName: string;
}

export function DeveloperPanel({companionName}: DeveloperPanelProps) {
  const [category, setCategory] = useState<FeedbackCategory>('Feature Request');
  const [senderName, setSenderName] = useState('');
  const [senderEmail, setSenderEmail] = useState('');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitResult, setSubmitResult] = useState<{
    deliveredViaEmail: boolean;
    mailtoUrl: string;
    note: string;
  } | null>(null);
  const [emailCopied, setEmailCopied] = useState(false);
  const [facebookCopied, setFacebookCopied] = useState(false);
  const [githubCopied, setGithubCopied] = useState(false);
  const [licenseCopied, setLicenseCopied] = useState(false);
  const formRef = useRef<HTMLFormElement | null>(null);

  const liveMailtoUrl = useMemo(() => {
    const subject = `[${companionName}] ${category}`;
    const bodyParts = [
      `Category: ${category}`,
      senderName.trim() ? `From: ${senderName.trim()}` : null,
      senderEmail.trim() ? `Reply Email: ${senderEmail.trim()}` : null,
      '',
      message.trim() || '(Write your message here)',
    ].filter((line): line is string => line !== null);
    return `mailto:${DEVELOPER_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(
      bodyParts.join('\n')
    )}`;
  }, [category, companionName, message, senderEmail, senderName]);

  const handleCopyEmail = async () => {
    try {
      await navigator.clipboard.writeText(DEVELOPER_EMAIL);
      setEmailCopied(true);
      window.setTimeout(() => setEmailCopied(false), 1800);
    } catch {
      setEmailCopied(false);
    }
  };

  const handleCopyFacebook = async () => {
    try {
      await navigator.clipboard.writeText(DEVELOPER_FACEBOOK_URL);
      setFacebookCopied(true);
      window.setTimeout(() => setFacebookCopied(false), 1800);
    } catch {
      setFacebookCopied(false);
    }
  };

  const handleCopyGithub = async () => {
    try {
      await navigator.clipboard.writeText(DEVELOPER_GITHUB_URL);
      setGithubCopied(true);
      window.setTimeout(() => setGithubCopied(false), 1800);
    } catch {
      setGithubCopied(false);
    }
  };

  const handleCopyLicense = async () => {
    try {
      await navigator.clipboard.writeText(PROPRIETARY_LICENSE_TEXT);
      setLicenseCopied(true);
      window.setTimeout(() => setLicenseCopied(false), 1800);
    } catch {
      setLicenseCopied(false);
    }
  };

  const handleRequestPermission = () => {
    setCategory('Licensing');
    setSubmitResult(null);
    setSubmitError(null);
    formRef.current?.scrollIntoView({behavior: 'smooth', block: 'start'});
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleanedMessage = message.trim();
    if (!cleanedMessage) {
      setSubmitError('Please enter your feature request, feedback, or question.');
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    setSubmitResult(null);

    try {
      const res = await apiFetch('/api/feedback', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          name: senderName.trim(),
          email: senderEmail.trim(),
          category,
          message: cleanedMessage,
          appName: companionName,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        deliveredViaEmail?: boolean;
        mailtoUrl?: string;
        message?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not send your message right now.');
      }

      setSubmitResult({
        deliveredViaEmail: Boolean(data.deliveredViaEmail),
        mailtoUrl: data.mailtoUrl || liveMailtoUrl,
        note:
          data.message ||
          (data.deliveredViaEmail
            ? `Sent straight to ${DEVELOPER_EMAIL}. Thank you!`
            : `Saved for ${DEVELOPER_NAME}. Tap "Open in Email App" below to also send it straight to ${DEVELOPER_EMAIL}.`),
      });
      setMessage('');
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Unable to send your message right now.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="quiet-scroll h-full overflow-y-auto px-5 py-6 space-y-7">
      {/* Header & Developer Identity */}
      <section className="space-y-4">
        <div>
          <h1 className="font-display text-2xl font-medium tracking-tight text-[#f3f1ec]">
            Developer
          </h1>
          <p className="mt-1 text-xs leading-relaxed text-[#9da3b0]">
            Creator details, feature requests, feedback, and usage license for {companionName}.
          </p>
        </div>

        <div className="rounded-2xl border border-white/[0.08] bg-[#141822] p-4 space-y-3">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#e2a66e]/35 bg-[#e2a66e]/10 text-[#e2a66e]">
              <User className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <p className="font-display text-lg font-medium leading-tight text-[#f3f1ec]">
                {DEVELOPER_NAME}
              </p>
              <p className="text-xs text-[#9da3b0]">Creator &amp; Sole Developer</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-[#0e1118] px-3 py-2.5">
            <a
              href={`mailto:${DEVELOPER_EMAIL}`}
              className="inline-flex min-w-0 items-center gap-2 text-xs font-mono text-[#ece9e1] transition hover:text-[#e2a66e]"
            >
              <Mail className="h-3.5 w-3.5 shrink-0 text-[#e2a66e]" />
              <span className="truncate">{DEVELOPER_EMAIL}</span>
            </a>
            <button
              type="button"
              onClick={() => void handleCopyEmail()}
              className="inline-flex min-h-[28px] shrink-0 items-center gap-1 rounded-lg border border-white/10 px-2.5 text-[11px] font-medium text-[#d8dce5] transition hover:border-[#e2a66e]/50 hover:text-[#f3f1ec]"
            >
              {emailCopied ? <Check className="h-3 w-3 text-[#e2a66e]" /> : <Copy className="h-3 w-3" />}
              {emailCopied ? 'Copied' : 'Copy'}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-[#0e1118] px-3 py-2.5">
            <a
              href={DEVELOPER_FACEBOOK_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-w-0 items-center gap-2 text-xs font-mono text-[#ece9e1] transition hover:text-[#e2a66e]"
            >
              <Globe className="h-3.5 w-3.5 shrink-0 text-[#e2a66e]" />
              <span className="truncate">{DEVELOPER_FACEBOOK_LABEL}</span>
              <ExternalLink className="h-3 w-3 shrink-0 text-[#8d93a1]" />
            </a>
            <button
              type="button"
              onClick={() => void handleCopyFacebook()}
              className="inline-flex min-h-[28px] shrink-0 items-center gap-1 rounded-lg border border-white/10 px-2.5 text-[11px] font-medium text-[#d8dce5] transition hover:border-[#e2a66e]/50 hover:text-[#f3f1ec]"
            >
              {facebookCopied ? <Check className="h-3 w-3 text-[#e2a66e]" /> : <Copy className="h-3 w-3" />}
              {facebookCopied ? 'Copied' : 'Copy'}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-[#0e1118] px-3 py-2.5">
            <a
              href={DEVELOPER_GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-w-0 items-center gap-2 text-xs font-mono text-[#ece9e1] transition hover:text-[#e2a66e]"
            >
              <Code2 className="h-3.5 w-3.5 shrink-0 text-[#e2a66e]" />
              <span className="truncate">{DEVELOPER_GITHUB_LABEL}</span>
              <ExternalLink className="h-3 w-3 shrink-0 text-[#8d93a1]" />
            </a>
            <button
              type="button"
              onClick={() => void handleCopyGithub()}
              className="inline-flex min-h-[28px] shrink-0 items-center gap-1 rounded-lg border border-white/10 px-2.5 text-[11px] font-medium text-[#d8dce5] transition hover:border-[#e2a66e]/50 hover:text-[#f3f1ec]"
            >
              {githubCopied ? <Check className="h-3 w-3 text-[#e2a66e]" /> : <Copy className="h-3 w-3" />}
              {githubCopied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      </section>

      {/* Contact & Feature Request Form */}
      <section className="space-y-3 border-t border-white/[0.08] pt-6">
        <div>
          <h2 className="text-sm font-semibold text-[#f3f1ec]">
            Send feedback or feature request
          </h2>
          <p className="mt-0.5 text-xs text-[#9da3b0]">
            Messages go to {DEVELOPER_NAME} ({DEVELOPER_EMAIL}).
          </p>
        </div>

        <form ref={formRef} onSubmit={handleSubmit} className="space-y-3">
          <div className="grid grid-cols-2 gap-1.5">
            {CATEGORIES.map((item) => {
              const active = category === item;
              return (
                <button
                  key={item}
                  type="button"
                  onClick={() => setCategory(item)}
                  className={`min-h-[34px] rounded-lg border px-2.5 text-xs font-medium transition ${
                    active
                      ? 'border-[#e2a66e]/60 bg-[#e2a66e]/15 text-[#e2a66e]'
                      : 'border-white/[0.08] bg-[#141822] text-[#9da3b0] hover:text-[#f3f1ec]'
                  }`}
                >
                  {item}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-[#9da3b0]">Your name (optional)</span>
              <input
                type="text"
                value={senderName}
                onChange={(e) => setSenderName(e.target.value)}
                maxLength={80}
                placeholder="Alex"
                className="h-[42px] w-full rounded-xl border border-white/10 bg-[#141822] px-3 text-sm text-[#f3f1ec] placeholder-[#6f7685] outline-none transition focus:border-[#e2a66e]/60"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-[#9da3b0]">Your email (optional)</span>
              <input
                type="email"
                value={senderEmail}
                onChange={(e) => setSenderEmail(e.target.value)}
                maxLength={120}
                placeholder="you@example.com"
                className="h-[42px] w-full rounded-xl border border-white/10 bg-[#141822] px-3 text-sm text-[#f3f1ec] placeholder-[#6f7685] outline-none transition focus:border-[#e2a66e]/60"
              />
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[#9da3b0]">Message</span>
            <textarea
              rows={4}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              maxLength={2000}
              placeholder={
                category === 'Licensing'
                  ? 'Describe how you would like to use or reference this project…'
                  : category === 'Bug Report'
                    ? 'What happened, and what device/browser are you using?'
                    : 'Share your idea, feature request, or feedback…'
              }
              className="w-full resize-none rounded-xl border border-white/10 bg-[#141822] px-3 py-2.5 text-sm leading-relaxed text-[#f3f1ec] placeholder-[#6f7685] outline-none transition focus:border-[#e2a66e]/60"
            />
          </label>

          {submitError && (
            <p className="rounded-xl border border-amber-500/30 bg-[#1c1614] px-3 py-2 text-xs text-[#f2cfa4]">
              {submitError}
            </p>
          )}

          {submitResult && (
            <div className="space-y-2 rounded-xl border border-[#e2a66e]/35 bg-[#1a1815] px-3.5 py-3 text-xs leading-relaxed text-[#ece9e1]">
              <p>{submitResult.note}</p>
              {!submitResult.deliveredViaEmail && (
                <a
                  href={submitResult.mailtoUrl}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#e2a66e] px-3 text-xs font-semibold text-[#14100b] transition hover:bg-[#eab582]"
                >
                  <Mail className="h-3.5 w-3.5" />
                  Open in Email App
                </a>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <button
              type="submit"
              disabled={submitting || !message.trim()}
              className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#e2a66e] px-4 text-sm font-semibold text-[#14100b] transition hover:bg-[#eab582] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Send className="h-4 w-4" />
              {submitting ? 'Sending…' : 'Send message'}
            </button>

            <a
              href={liveMailtoUrl}
              className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-white/12 bg-[#141822] px-3.5 text-xs font-medium text-[#d8dce5] transition hover:border-[#e2a66e]/50 hover:text-[#f3f1ec] whitespace-nowrap shrink-0"
            >
              <Mail className="h-3.5 w-3.5" />
              Email app
            </a>
          </div>
        </form>
      </section>

      {/* Proprietary License */}
      <section className="space-y-3 border-t border-white/[0.08] pt-6 pb-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[#e2a66e]" />
            <h2 className="text-sm font-semibold text-[#f3f1ec]">
              License &amp; Ownership
            </h2>
          </div>
          <button
            type="button"
            onClick={() => void handleCopyLicense()}
            className="inline-flex min-h-[28px] items-center gap-1 rounded-lg border border-white/10 px-2.5 text-[11px] font-medium text-[#d8dce5] transition hover:border-[#e2a66e]/50 hover:text-[#f3f1ec]"
          >
            {licenseCopied ? <Check className="h-3 w-3 text-[#e2a66e]" /> : <Copy className="h-3 w-3" />}
            {licenseCopied ? 'Copied' : 'Copy'}
          </button>
        </div>

        <div className="rounded-2xl border border-[#e2a66e]/30 bg-[#171512] p-4 space-y-2.5 text-xs leading-relaxed text-[#dfd9cc]">
          <p className="font-semibold text-[#f3f1ec]">
            Copyright © 2026 {DEVELOPER_NAME} — All Rights Reserved.
          </p>
          <p>
            This application, including its source code, architecture, interface design, and
            documentation, is the original creation and exclusive intellectual property of{' '}
            <span className="font-medium text-[#f3f1ec]">{DEVELOPER_NAME}</span>.
          </p>
          <ul className="list-disc space-y-1 pl-4 text-[#cbc4b6]">
            <li>Any use requires prior written approval from {DEVELOPER_NAME}.</li>
            <li>No duplication, copying, cloning, or redistribution of this code is allowed.</li>
            <li>No modification or derivative works are permitted without written consent.</li>
          </ul>
          <button
            type="button"
            onClick={handleRequestPermission}
            className="mt-1 inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#e2a66e]/40 bg-[#e2a66e]/10 px-3 text-xs font-medium text-[#e2a66e] transition hover:bg-[#e2a66e]/20"
          >
            Request permission
          </button>
        </div>
      </section>
    </div>
  );
}
