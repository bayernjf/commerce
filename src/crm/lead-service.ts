// growth-os G2 CRM use-case orchestration: contacts, leads (state machine),
// signal→lead promotion, follow-up timeline and watch reminders.

import { Errors } from '../research/errors.js';
import type { Signal } from '../research/types.js';
import type { StorageTxn } from '../storage/driver.js';
import type { PageQuery } from '../util/page.js';
import type { CrmRepository } from './repository.js';
import {
  LEAD_SOURCE_TYPES,
  LEAD_STATUSES,
  LEAD_TRANSITIONS,
  type Contact,
  type ContactInput,
  type ImportedLeadInput,
  type Lead,
  type LeadEvent,
  type LeadFollowup,
  type LeadFollowupInput,
  type LeadInput,
  type LeadStatus,
} from './types.js';
import type { WatchPort } from './watch.js';

export interface SignalSource {
  listSignals(topicId: string): Promise<Signal[]>;
}

export interface LeadServiceDeps {
  repo: CrmRepository;
  signals: SignalSource;
  watch: WatchPort;
  leadMinScore?: number;
  now?: () => string;
}

export class LeadService {
  private readonly repo: CrmRepository;
  private readonly signals: SignalSource;
  private readonly watch: WatchPort;
  private readonly leadMinScore: number;
  private readonly now: () => string;

  constructor(deps: LeadServiceDeps) {
    this.repo = deps.repo;
    this.signals = deps.signals;
    this.watch = deps.watch;
    this.leadMinScore = deps.leadMinScore ?? 60;
    this.now = deps.now ?? (() => new Date().toISOString());
  }

  // ---------- contacts ----------

  async createContact(input: ContactInput): Promise<Contact> {
    if (!input.name || input.name.trim().length === 0) {
      throw Errors.validation('contact name is required');
    }
    if (input.sourceType && !LEAD_SOURCE_TYPES.includes(input.sourceType)) {
      throw Errors.validation('unknown source type', { sourceType: input.sourceType });
    }
    return this.repo.createContact(input, this.now());
  }

  async getContact(id: string): Promise<Contact> {
    const contact = await this.repo.getContact(id);
    if (!contact) throw Errors.notFound(`contact ${id}`);
    return contact;
  }

  listContacts(page?: PageQuery): Promise<Contact[]> {
    return this.repo.listContacts(page);
  }

  // ---------- leads ----------

  async createLead(input: LeadInput): Promise<Lead> {
    if (!input.title || input.title.trim().length === 0) {
      throw Errors.validation('lead title is required');
    }
    if (input.sourceType && !LEAD_SOURCE_TYPES.includes(input.sourceType)) {
      throw Errors.validation('unknown source type', { sourceType: input.sourceType });
    }
    if (input.score !== undefined && (input.score < 0 || input.score > 100)) {
      throw Errors.validation('score must be within 0..100');
    }
    return this.repo.createLead(input, this.now());
  }

  async getLead(id: string): Promise<Lead> {
    const lead = await this.repo.getLead(id);
    if (!lead) throw Errors.notFound(`lead ${id}`);
    return lead;
  }

  listLeads(status?: LeadStatus, page?: PageQuery): Promise<Lead[]> {
    return this.repo.listLeads(status, page);
  }

  /**
   * Promote high-intent signals (signalType=intent, score >= leadMinScore)
   * into leads. Idempotent: a signal already promoted is skipped (one lead per
   * source signal, enforced by the unique source_signal_id).
   */
  async promoteSignalsToLeads(topicId: string): Promise<Lead[]> {
    const signals = await this.signals.listSignals(topicId);
    const created: Lead[] = [];
    for (const s of signals) {
      if (s.signalType !== 'intent') continue;
      if (s.score < this.leadMinScore) continue;
      const existing = await this.repo.findLeadBySignal(s.id);
      if (existing) continue;
      created.push(
        await this.repo.createLead(
          {
            sourceType: 'signal',
            sourceSignalId: s.id,
            title: s.title,
            summary: s.content,
            score: s.score,
            scoreBreakdown: s.scoreBreakdown,
          },
          this.now(),
        ),
      );
    }
    return created;
  }

  // ---------- generic import (T-G2-07) ----------

  private validateImport(input: ImportedLeadInput): void {
    if (!input.sourceRef || input.sourceRef.trim().length === 0) {
      throw Errors.validation('import sourceRef is required');
    }
    if (!input.title || input.title.trim().length === 0) {
      throw Errors.validation('lead title is required');
    }
    if (input.score !== undefined && (input.score < 0 || input.score > 100)) {
      throw Errors.validation('score must be within 0..100');
    }
  }

  private contactInputFor(input: ImportedLeadInput): ContactInput | undefined {
    if (!input.contactName || input.contactName.trim().length === 0) return undefined;
    return {
      name: input.contactName.trim(),
      ...(input.contactEmail ? { email: input.contactEmail } : {}),
      ...(input.company ? { company: input.company } : {}),
      sourceType: 'import',
      sourceRefs: [input.sourceRef],
    };
  }

  private leadInputFor(
    input: ImportedLeadInput,
    contactId?: string,
  ): LeadInput {
    return {
      sourceType: 'import',
      sourceRef: input.sourceRef,
      ...(contactId ? { contactId } : {}),
      title: input.title,
      ...(input.summary ? { summary: input.summary } : {}),
      ...(input.score !== undefined ? { score: input.score } : {}),
    };
  }

  /** Import one record (webhook/manual). It enters the state machine as 'new'. */
  async importLead(input: ImportedLeadInput): Promise<Lead> {
    this.validateImport(input);
    const now = this.now();
    const contactInput = this.contactInputFor(input);
    let contactId: string | undefined;
    if (contactInput) {
      const contact = await this.repo.createContact(contactInput, now);
      contactId = contact.id;
    }
    return this.repo.createLead(this.leadInputFor(input, contactId), now);
  }

  /**
   * Import a batch (CSV) atomically: every contact/lead is created in one
   * transaction and any invalid row rolls the whole batch back.
   */
  async importLeadsBatch(inputs: ImportedLeadInput[]): Promise<Lead[]> {
    if (inputs.length === 0) return [];
    for (const input of inputs) this.validateImport(input);
    const now = this.now();
    return this.repo.transaction(async (tx: StorageTxn) => {
      const leads: Lead[] = [];
      for (const input of inputs) {
        const contactInput = this.contactInputFor(input);
        let contactId: string | undefined;
        if (contactInput) {
          const contact = await this.repo.createContactOnTx(tx, contactInput, now);
          contactId = contact.id;
        }
        leads.push(await this.repo.createLeadOnTx(tx, this.leadInputFor(input, contactId), now));
      }
      return leads;
    });
  }

  /** Move a lead through the state machine; illegal transitions fail closed. */
  async transitionLead(id: string, toStatus: LeadStatus, note = ''): Promise<Lead> {
    const lead = await this.repo.getLead(id);
    if (!lead) throw Errors.notFound(`lead ${id}`);
    if (!LEAD_STATUSES.includes(toStatus)) {
      throw Errors.validation('unknown lead status', { status: toStatus });
    }
    const allowed = LEAD_TRANSITIONS[lead.status];
    if (!allowed.includes(toStatus)) {
      throw Errors.invalidTransition(`cannot move lead from ${lead.status} to ${toStatus}`);
    }
    const now = this.now();
    const { changes } = await this.repo.transitionLeadStatus(
      id,
      lead.status,
      toStatus,
      note,
      now,
    );
    if (changes === 0) throw Errors.notFound(`lead ${id}`);
    const updated = await this.repo.getLead(id);
    if (!updated) throw Errors.notFound(`lead ${id}`);
    return updated;
  }

  listLeadEvents(id: string, page?: PageQuery): Promise<LeadEvent[]> {
    return this.repo.listLeadEvents(id, page);
  }

  async attachContact(leadId: string, contactId: string): Promise<Lead> {
    const lead = await this.repo.getLead(leadId);
    if (!lead) throw Errors.notFound(`lead ${leadId}`);
    const contact = await this.repo.getContact(contactId);
    if (!contact) throw Errors.notFound(`contact ${contactId}`);
    const changes = await this.repo.attachContact(leadId, contactId, this.now());
    if (changes === 0) throw Errors.notFound(`lead ${leadId}`);
    const updated = await this.repo.getLead(leadId);
    if (!updated) throw Errors.notFound(`lead ${leadId}`);
    return updated;
  }

  // ---------- followups / watch ----------

  async addFollowup(leadId: string, input: LeadFollowupInput): Promise<LeadFollowup> {
    const lead = await this.repo.getLead(leadId);
    if (!lead) throw Errors.notFound(`lead ${leadId}`);
    if (!input.action || input.action.trim().length === 0) {
      throw Errors.validation('followup action is required');
    }
    return this.repo.addFollowup(leadId, input, this.now());
  }

  listFollowups(leadId: string, page?: PageQuery): Promise<LeadFollowup[]> {
    return this.repo.listFollowups(leadId, page);
  }

  async completeFollowup(id: string): Promise<void> {
    const changes = await this.repo.completeFollowup(id, this.now());
    if (changes === 0) throw Errors.notFound(`followup ${id}`);
  }

  /** Watch tick (stub): followups due now and not yet done. */
  listDueFollowups(page?: PageQuery): Promise<LeadFollowup[]> {
    return this.watch.listDue(this.now(), page);
  }
}
