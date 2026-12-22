-- The messaging schema: conversations, messages, actors, memory, tasks and the
-- send ledger. Records (customers, jobs, invoices) live in prisma/records.prisma.

CREATE SCHEMA comms;

CREATE TYPE comms."ActorKind" AS ENUM (
    'provider',
    'homeowner',
    'crew',
    'parent',
    'ai'
);

CREATE TYPE comms."AgeTransitionKind" AS ENUM (
    'signup_under_18',
    'signup_18_plus',
    'independence_requested',
    'independence_approved',
    'independence_denied',
    'parent_link_deactivated',
    'parent_link_reactivated'
);

CREATE TYPE comms."AssistantTodoItemStatus" AS ENUM (
    'done',
    'deferred',
    'dismissed'
);

CREATE TYPE comms."BookingCommunicationDeliveryStatus" AS ENUM (
    'queued',
    'accepted',
    'delivered',
    'failed',
    'cancelled',
    'skipped'
);

CREATE TYPE comms."ChannelEndpointPurpose" AS ENUM (
    'primary',
    'homeowner_intake',
    'team_internal',
    'support'
);

CREATE TYPE comms."CommitmentMadeBy" AS ENUM (
    'village',
    'provider'
);

CREATE TYPE comms."CommitmentStatus" AS ENUM (
    'open',
    'fulfilled',
    'cancelled',
    'expired'
);

CREATE TYPE comms."ConsentMethod" AS ENUM (
    'sms',
    'email',
    'dashboard',
    'in_person'
);

CREATE TYPE comms."ConversationChannel" AS ENUM (
    'sms',
    'email',
    'app'
);

CREATE TYPE comms."ConversationEventKind" AS ENUM (
    'booking_confirmed',
    'booking_cancelled',
    'quote_sent',
    'quote_accepted',
    'invoice_sent',
    'invoice_paid',
    'customer_inquiry',
    'provider_relay',
    'status_change',
    'provider_debrief',
    'dashboard_action',
    'schedule_change'
);

CREATE TYPE comms."ConversationMode" AS ENUM (
    'provider_dm',
    'homeowner_dm',
    'crew_dm',
    'parent_dm',
    'customer_group',
    'team_group'
);

CREATE TYPE comms."ConversationNeedStatus" AS ENUM (
    'active',
    'cards_sent',
    'closed'
);

CREATE TYPE comms."CrewRole" AS ENUM (
    'crew',
    'lead_crew'
);

CREATE TYPE comms."DirectiveScope" AS ENUM (
    'all_customers',
    'service_category',
    'specific_customer'
);

CREATE TYPE comms."FirstReplyMode" AS ENUM (
    'direct',
    'group'
);

CREATE TYPE comms."GatewaySendKind" AS ENUM (
    'agent_reply',
    'booking_confirmation',
    'calendar_invite',
    'invite_update',
    'confirmation_24h',
    'reminder_30m',
    'on_my_way',
    'invoice',
    'quote',
    'receipt',
    'payment_reminder',
    'review_request',
    'intro',
    'status_update',
    'notice'
);

CREATE TYPE comms."GatewaySendStatus" AS ENUM (
    'sent',
    'deferred',
    'merged',
    'suppressed',
    'held',
    'failed',
    'cancelled'
);

CREATE TYPE comms."ImportItemDecision" AS ENUM (
    'include',
    'needs_review',
    'accepted',
    'excluded'
);

CREATE TYPE comms."ImportItemKind" AS ENUM (
    'customer',
    'booking',
    'invoice',
    'plan'
);

CREATE TYPE comms."ImportRunStatus" AS ENUM (
    'profiling',
    'planning',
    'staged',
    'confirmed',
    'committing',
    'committed',
    'undone',
    'failed',
    'abandoned'
);

CREATE TYPE comms."ImportStarter" AS ENUM (
    'owner',
    'staff'
);

CREATE TYPE comms."InboxTaskEventKind" AS ENUM (
    'provider_request',
    'village_reply',
    'village_error',
    'sweeper_nudge',
    'action_receipt',
    'external_outcome',
    'delivery_failure'
);

CREATE TYPE comms."InboxTaskKind" AS ENUM (
    'quote_requested',
    'callback_requested',
    'confirm_send',
    'schedule_conflict',
    'crew_attention',
    'review',
    'held_message',
    'lead_gone_quiet',
    'autopay_failed',
    'payment_disputed',
    'lead_ads_disconnected',
    'lead_ads_form_check',
    'quickbooks_sync'
);

CREATE TYPE comms."InboxTaskStatus" AS ENUM (
    'open',
    'resolved',
    'dismissed',
    'processing',
    'awaiting_outcome'
);

CREATE TYPE comms."IndependenceReviewStatus" AS ENUM (
    'pending',
    'approved',
    'denied',
    'more_info_requested'
);

CREATE TYPE comms."MemoryEntryCategory" AS ENUM (
    'pricing',
    'preference',
    'logistics',
    'relationship',
    'history',
    'service_detail',
    'standing_instruction'
);

CREATE TYPE comms."MemoryEntrySource" AS ENUM (
    'provider_chat',
    'homeowner_sms',
    'homeowner_email',
    'provider_email',
    'crm_note',
    'tool_result',
    'phone_call_debrief',
    'group_chat',
    'dashboard',
    'observation',
    'system'
);

CREATE TYPE comms."MemoryWrittenBy" AS ENUM (
    'provider',
    'customer',
    'system'
);

CREATE TYPE comms."MessageDirection" AS ENUM (
    'inbound',
    'outbound'
);

CREATE TYPE comms."MessageStatus" AS ENUM (
    'queued',
    'sent',
    'delivered',
    'failed',
    'received'
);

CREATE TYPE comms."OutboundStatus" AS ENUM (
    'pending_approval',
    'approved',
    'sent',
    'cancelled',
    'rejected'
);

CREATE TYPE comms."OutboundTrigger" AS ENUM (
    'reminder',
    'follow_up',
    'recurring_billing',
    'safety_alert',
    'weekly_summary',
    'quote_delivery',
    'invoice_delivery',
    'quote_follow_up',
    'payment_reminder',
    'job_completion_report',
    'seasonal_outreach',
    'daily_digest',
    'weekly_digest',
    'monthly_digest',
    'welcome',
    'review_request'
);

CREATE TYPE comms."ParentRelationship" AS ENUM (
    'mom',
    'dad',
    'guardian',
    'other'
);

CREATE TYPE comms."ParticipantRole" AS ENUM (
    'provider',
    'homeowner',
    'crew',
    'parent',
    'ai'
);

CREATE TYPE comms."PlanOfferAnswer" AS ENUM (
    'yes',
    'no'
);

CREATE TYPE comms."ProviderTier" AS ENUM (
    'free',
    'starter',
    'growth',
    'scale'
);

CREATE TYPE comms."SettingsChangeActor" AS ENUM (
    'vinny',
    'provider'
);

CREATE TYPE comms."SuppressionReason" AS ENUM (
    'bounced',
    'complained',
    'unsubscribed',
    'manual'
);

CREATE TYPE comms."TransportDeliveryStatus" AS ENUM (
    'accepted',
    'delivered',
    'failed',
    'unknown'
);

CREATE TYPE comms."TransportProvider" AS ENUM (
    'blooio',
    'agentmail',
    'resend'
);

CREATE TYPE comms."UsagePurpose" AS ENUM (
    'identity_hint',
    'classifier',
    'main_agent',
    'tool_arg_gen',
    'redactor',
    'memory_consolidation',
    'app_chat',
    'import_plan',
    'import_extract'
);

CREATE TABLE comms.actors (
    id uuid NOT NULL,
    kind comms."ActorKind" NOT NULL,
    tenant_id uuid,
    phone_e164 text,
    email text,
    first_name text,
    last_name text,
    zip text,
    inferred_facts jsonb DEFAULT '{}'::jsonb NOT NULL,
    intake_version integer DEFAULT 1 NOT NULL,
    linked_user_id uuid,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone NOT NULL
);

CREATE TABLE comms.age_transition_events (
    id uuid NOT NULL,
    provider_profile_id uuid NOT NULL,
    occurred_at timestamp with time zone NOT NULL,
    kind comms."AgeTransitionKind" NOT NULL,
    triggering_actor_id uuid,
    notes text,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE comms.assistant_todo_item_states (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    item_key character varying(200) NOT NULL,
    status comms."AssistantTodoItemStatus" NOT NULL,
    note character varying(200),
    defer_until timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE comms.booking_calendar_invites (
    id uuid NOT NULL,
    booking_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    uid text NOT NULL,
    sequence integer DEFAULT 0 NOT NULL,
    customer_email text,
    status text DEFAULT 'active'::text NOT NULL,
    sent_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone NOT NULL
);

CREATE TABLE comms.booking_communication_deliveries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    booking_id uuid NOT NULL,
    control_id text NOT NULL,
    channel comms."ConversationChannel" NOT NULL,
    queue_item_id uuid,
    message_id uuid,
    status comms."BookingCommunicationDeliveryStatus" DEFAULT 'queued'::comms."BookingCommunicationDeliveryStatus" NOT NULL,
    reason text,
    scheduled_for timestamp with time zone NOT NULL,
    accepted_at timestamp with time zone,
    delivered_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone NOT NULL
);

CREATE TABLE comms.business_directives (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    scope comms."DirectiveScope" NOT NULL,
    scope_value text,
    content text NOT NULL,
    priority integer DEFAULT 0 NOT NULL,
    valid_from timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    valid_until timestamp with time zone,
    superseded_by_id uuid,
    source_conversation_id uuid,
    source_message_id uuid,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE comms.channel_endpoints (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    channel comms."ConversationChannel" NOT NULL,
    address text NOT NULL,
    external_id text,
    purpose comms."ChannelEndpointPurpose" NOT NULL,
    active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    warmup_started_at timestamp with time zone,
    is_shared boolean DEFAULT false NOT NULL
);

CREATE TABLE comms.commitments (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    customer_actor_id uuid,
    conversation_id uuid NOT NULL,
    source_message_id uuid,
    made_by comms."CommitmentMadeBy" NOT NULL,
    content text NOT NULL,
    due_at timestamp with time zone,
    status comms."CommitmentStatus" DEFAULT 'open'::comms."CommitmentStatus" NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    resolved_at timestamp with time zone
);

CREATE TABLE comms.communication_sample_attempts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    control_id text NOT NULL,
    dedupe_bucket timestamp with time zone NOT NULL,
    status text DEFAULT 'processing'::text NOT NULL,
    channel_results jsonb,
    lease_expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone NOT NULL
);

CREATE TABLE comms.consent_records (
    id uuid NOT NULL,
    provider_profile_id uuid NOT NULL,
    obtained_at timestamp with time zone NOT NULL,
    obtained_method comms."ConsentMethod" NOT NULL,
    consenting_actor_id uuid NOT NULL,
    parent_attestation_text text NOT NULL,
    provider_attestation_text text NOT NULL,
    document_version text NOT NULL,
    artifacts jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE comms.contact_card_stages (
    chat_id text NOT NULL,
    status text NOT NULL,
    staged_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE comms.conversation_contexts (
    id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    active_need text,
    collected_facts jsonb DEFAULT '{}'::jsonb NOT NULL,
    pending_asks text[],
    updated_at timestamp with time zone NOT NULL
);

CREATE TABLE comms.conversation_events (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    customer_actor_id uuid,
    kind comms."ConversationEventKind" NOT NULL,
    summary text NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE comms.conversation_needs (
    id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    category text,
    status comms."ConversationNeedStatus" DEFAULT 'active'::comms."ConversationNeedStatus" NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone NOT NULL
);

CREATE TABLE comms.conversation_participants (
    id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    role comms."ParticipantRole" NOT NULL,
    scopes jsonb,
    phone_e164 text,
    email text,
    added_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    removed_at timestamp with time zone,
    last_read_at timestamp with time zone
);

CREATE TABLE comms.conversations (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    mode comms."ConversationMode" NOT NULL,
    channels comms."ConversationChannel"[],
    primary_channel comms."ConversationChannel" NOT NULL,
    blooio_sid text,
    agentmail_thread_id text,
    job_id uuid,
    subject text,
    scoped_to_provider_profile_id uuid,
    active boolean DEFAULT true NOT NULL,
    last_inbound_at timestamp with time zone,
    last_outbound_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    linked_provider_profile_id uuid,
    agent_muted_at timestamp with time zone
);

CREATE TABLE comms.crew_members (
    id uuid NOT NULL,
    actor_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    role comms."CrewRole" NOT NULL,
    scopes text[],
    invited_at timestamp with time zone,
    accepted_at timestamp with time zone,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone NOT NULL
);

CREATE TABLE comms.customer_communication_overrides (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    control_id text NOT NULL,
    enabled boolean NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    body_override text
);

CREATE TABLE comms.customer_dossiers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    customer_actor_id uuid NOT NULL,
    briefing_text text NOT NULL,
    briefing_json jsonb DEFAULT '{}'::jsonb NOT NULL,
    version_hash text NOT NULL,
    refreshed_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone NOT NULL
);

CREATE TABLE comms.customer_memory_entries (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    customer_actor_id uuid NOT NULL,
    source comms."MemoryEntrySource" NOT NULL,
    category comms."MemoryEntryCategory" NOT NULL,
    content text NOT NULL,
    confidence double precision DEFAULT 0.9 NOT NULL,
    valid_from timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    valid_until timestamp with time zone,
    superseded_by_id uuid,
    superseded_entry_id uuid,
    source_conversation_id uuid,
    source_message_id uuid,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    written_by comms."MemoryWrittenBy" DEFAULT 'system'::comms."MemoryWrittenBy" NOT NULL,
    booking_id uuid,
    property_key text,
    crew_member_id uuid
);

CREATE TABLE comms.customer_sends (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    conversation_id uuid,
    customer_actor_id uuid,
    customer_id uuid,
    booking_id uuid,
    channel comms."ConversationChannel" NOT NULL,
    recipient text NOT NULL,
    kind comms."GatewaySendKind" NOT NULL,
    automated boolean DEFAULT true NOT NULL,
    status comms."GatewaySendStatus" NOT NULL,
    reason text,
    dedupe_key text NOT NULL,
    slot text,
    body text NOT NULL,
    subject text,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    message_id uuid,
    external_id text,
    send_at timestamp with time zone,
    held_until timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone NOT NULL
);

CREATE TABLE comms.email_reply_routes (
    code text NOT NULL,
    tenant_id uuid NOT NULL,
    kind text NOT NULL,
    recipient_email text,
    conversation_id uuid,
    customer_actor_id uuid,
    booking_id uuid,
    ics_uid text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE comms.free_agent_reply_slots (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    lead_key text NOT NULL,
    month_key text NOT NULL,
    slot integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE comms.import_files (
    id uuid NOT NULL,
    run_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    file_name character varying(255) NOT NULL,
    storage_path text NOT NULL,
    content_type character varying(120),
    byte_size integer NOT NULL,
    route character varying(40) NOT NULL,
    profile jsonb,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE comms.import_items (
    id uuid NOT NULL,
    run_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    kind comms."ImportItemKind" NOT NULL,
    key character varying(500) NOT NULL,
    payload jsonb NOT NULL,
    confidence double precision DEFAULT 1 NOT NULL,
    flags jsonb DEFAULT '[]'::jsonb NOT NULL,
    decision comms."ImportItemDecision" DEFAULT 'include'::comms."ImportItemDecision" NOT NULL,
    target_id uuid,
    source_file character varying(255) NOT NULL,
    source_sheet character varying(255) NOT NULL,
    source_row integer NOT NULL,
    committed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone NOT NULL
);

CREATE TABLE comms.import_runs (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    conversation_id uuid,
    status comms."ImportRunStatus" DEFAULT 'profiling'::comms."ImportRunStatus" NOT NULL,
    started_by comms."ImportStarter" NOT NULL,
    staff_user_id uuid,
    staged_plan jsonb,
    plan_hash character varying(64),
    preview jsonb,
    counts jsonb DEFAULT '{}'::jsonb NOT NULL,
    ai_cost_micros bigint DEFAULT 0 NOT NULL,
    confirmed_at timestamp with time zone,
    confirmed_by_user_id uuid,
    confirmed_plan_hash character varying(64),
    import_batch_id uuid,
    committed_at timestamp with time zone,
    undone_at timestamp with time zone,
    failure_reason character varying(500),
    purge_after timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone NOT NULL
);

CREATE TABLE comms.inbound_reactions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    external_message_id text NOT NULL,
    sender_phone text NOT NULL,
    reaction text NOT NULL,
    action text NOT NULL,
    part_index integer DEFAULT '-1'::integer NOT NULL,
    attachment_index integer,
    handled boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE comms.inbox_task_events (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    task_id uuid NOT NULL,
    kind comms."InboxTaskEventKind" NOT NULL,
    body text NOT NULL,
    delegate_id uuid,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE comms.inbox_tasks (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    kind comms."InboxTaskKind" NOT NULL,
    status comms."InboxTaskStatus" DEFAULT 'open'::comms."InboxTaskStatus" NOT NULL,
    title text NOT NULL,
    preview text NOT NULL,
    referenced_conversation_id uuid NOT NULL,
    subject_actor_id uuid,
    source_conversation_event_id uuid,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    resolved_at timestamp with time zone,
    resolved_by_actor_id uuid
);

CREATE TABLE comms.independence_review_requests (
    id uuid NOT NULL,
    provider_profile_id uuid NOT NULL,
    status comms."IndependenceReviewStatus" NOT NULL,
    self_attested_at timestamp with time zone NOT NULL,
    self_attestation_text text NOT NULL,
    reviewed_at timestamp with time zone,
    reviewed_by uuid,
    review_outcome text,
    review_notes text,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone NOT NULL
);

CREATE TABLE comms.map_links (
    id uuid NOT NULL,
    code character varying(16) NOT NULL,
    tenant_id uuid NOT NULL,
    query character varying(300) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE comms.message_attachments (
    id uuid NOT NULL,
    message_id uuid NOT NULL,
    storage_url text NOT NULL,
    filename text NOT NULL,
    mime_type text NOT NULL,
    size_bytes integer NOT NULL,
    exif_stripped boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE comms.messages (
    id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    channel comms."ConversationChannel" NOT NULL,
    direction comms."MessageDirection" NOT NULL,
    author_actor_id uuid,
    status comms."MessageStatus" NOT NULL,
    body text,
    subject text,
    body_text text,
    body_html text,
    in_reply_to text,
    "references" text[],
    blooio_message_sid text,
    agentmail_message_id text,
    tool_calls jsonb DEFAULT '[]'::jsonb NOT NULL,
    redacted boolean DEFAULT false NOT NULL,
    error_reason text,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE comms.outbound_queue_items (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    conversation_id uuid,
    channel comms."ConversationChannel" NOT NULL,
    trigger comms."OutboundTrigger" NOT NULL,
    body text NOT NULL,
    subject text,
    status comms."OutboundStatus" NOT NULL,
    requested_by uuid,
    approved_by uuid,
    scheduled_for timestamp with time zone NOT NULL,
    sent_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    body_html text,
    to_email text,
    to_name text,
    to_phone text
);

CREATE TABLE comms.plan_offers (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    booking_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    customer_phone character varying(20) NOT NULL,
    sign_up_url character varying(500) NOT NULL,
    frequency character varying(20) NOT NULL,
    price_per_visit_cents integer NOT NULL,
    street_weekday integer,
    card_available boolean DEFAULT false NOT NULL,
    message_id text,
    asked_at timestamp with time zone NOT NULL,
    answer comms."PlanOfferAnswer",
    answered_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE comms.prospect_customers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    draft_id uuid NOT NULL,
    name text NOT NULL,
    phone text,
    email text,
    raw_address text,
    address text,
    lat double precision,
    lng double precision,
    notes text,
    last_job_date text,
    source text NOT NULL,
    needs_review boolean DEFAULT false NOT NULL,
    imported_customer_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE comms.prospect_route_plans (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    draft_id uuid NOT NULL,
    token text NOT NULL,
    plan jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE comms.prospect_sample_quotes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    draft_id uuid NOT NULL,
    token text NOT NULL,
    customer_name text NOT NULL,
    customer_address text,
    line_items jsonb NOT NULL,
    notes text,
    imported_quote_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE comms.provider_parent_links (
    id uuid NOT NULL,
    provider_profile_id uuid NOT NULL,
    parent_actor_id uuid NOT NULL,
    relationship comms."ParentRelationship" NOT NULL,
    is_primary boolean NOT NULL,
    active boolean DEFAULT true NOT NULL,
    consent_granted_at timestamp with time zone NOT NULL,
    deactivated_at timestamp with time zone,
    deactivated_by uuid,
    deactivation_reason text,
    notification_policy jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone NOT NULL
);

CREATE TABLE comms.provider_preferences (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    tool_policy jsonb DEFAULT '{}'::jsonb NOT NULL,
    notification_routing jsonb DEFAULT '{}'::jsonb NOT NULL,
    channel_policy jsonb DEFAULT '{}'::jsonb NOT NULL,
    tier comms."ProviderTier" DEFAULT 'free'::comms."ProviderTier" NOT NULL,
    monthly_token_allowance bigint DEFAULT 0 NOT NULL,
    overage_rate_micros bigint DEFAULT 0 NOT NULL,
    quiet_hours_start text,
    quiet_hours_end text,
    quiet_hours_timezone text,
    proactive_enabled boolean DEFAULT false NOT NULL,
    soft_cap_percent integer DEFAULT 150 NOT NULL,
    hard_cap_enabled boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    welcome_sent_at timestamp with time zone,
    preferred_language character varying(10),
    quiet_digest_sent_at timestamp with time zone,
    welcome_sms_sent_at timestamp with time zone,
    contact_card_sent_at timestamp with time zone,
    onboarding_carousel_sent_at timestamp with time zone,
    onboarding_carousel_message_sid text,
    onboarding_carousel_message_ids jsonb DEFAULT '[]'::jsonb NOT NULL,
    onboarding_carousel_image_urls jsonb DEFAULT '[]'::jsonb NOT NULL,
    onboarding_card_choice character varying(32),
    first_reply_mode comms."FirstReplyMode" DEFAULT 'direct'::comms."FirstReplyMode" NOT NULL
);

CREATE TABLE comms.provider_signup_drafts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    phone_e164 text NOT NULL,
    conversation_id uuid,
    first_name text,
    last_name text,
    business_name text,
    email text,
    service_area text,
    services jsonb DEFAULT '[]'::jsonb NOT NULL,
    bio text,
    signup_token_hash text,
    signup_token_expires_at timestamp with time zone,
    signup_link_sent_at timestamp with time zone,
    claimed_at timestamp with time zone,
    claimed_provider_profile_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    home_base_address text,
    home_base_lat double precision,
    home_base_lng double precision,
    google_place_id text,
    reviews_query text,
    reviews_card_token text,
    customers_token text
);

CREATE TABLE comms.receipt_deliveries (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    invoice_id uuid NOT NULL,
    payment_transition_id text NOT NULL,
    status text DEFAULT 'processing'::text NOT NULL,
    sms_status text DEFAULT 'pending'::text NOT NULL,
    sms_reason text,
    email_status text DEFAULT 'pending'::text NOT NULL,
    email_reason text,
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone NOT NULL
);

CREATE TABLE comms.settings_change_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    actor comms."SettingsChangeActor" NOT NULL,
    summary text NOT NULL,
    patch jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE comms.storefront_lead_receipts (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    lead_id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    customer_actor_id uuid NOT NULL,
    inbound_message_id uuid NOT NULL,
    owner_alert_sent_at timestamp with time zone,
    owner_alert_gave_up_at timestamp with time zone,
    owner_alert_failed_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone NOT NULL
);

CREATE TABLE comms.suppressions (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    channel comms."ConversationChannel" NOT NULL,
    address text NOT NULL,
    reason comms."SuppressionReason" NOT NULL,
    allowed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE comms.transport_ledger (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    message_id uuid,
    channel comms."ConversationChannel" NOT NULL,
    direction comms."MessageDirection" NOT NULL,
    provider comms."TransportProvider" NOT NULL,
    cost_micros bigint NOT NULL,
    external_id text,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    status comms."TransportDeliveryStatus" DEFAULT 'accepted'::comms."TransportDeliveryStatus" NOT NULL,
    delivered_at timestamp with time zone,
    failure_reason text
);

CREATE TABLE comms.usage_ledger (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    conversation_id uuid,
    message_id uuid,
    channel comms."ConversationChannel" NOT NULL,
    mode comms."ConversationMode" NOT NULL,
    model text NOT NULL,
    input_tokens bigint NOT NULL,
    output_tokens bigint NOT NULL,
    cached_input_tokens bigint NOT NULL,
    cache_creation_tokens bigint NOT NULL,
    cost_micro_dollars bigint NOT NULL,
    purpose comms."UsagePurpose" NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE comms.usage_rollups (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    period_start timestamp with time zone NOT NULL,
    period_end timestamp with time zone NOT NULL,
    sms_input_tokens bigint NOT NULL,
    sms_output_tokens bigint NOT NULL,
    email_input_tokens bigint NOT NULL,
    email_output_tokens bigint NOT NULL,
    cached_input_tokens bigint NOT NULL,
    total_cost_micros bigint NOT NULL,
    finalized_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone NOT NULL
);

ALTER TABLE ONLY comms.actors
    ADD CONSTRAINT actors_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.age_transition_events
    ADD CONSTRAINT age_transition_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.assistant_todo_item_states
    ADD CONSTRAINT assistant_todo_item_states_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.booking_calendar_invites
    ADD CONSTRAINT booking_calendar_invites_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.booking_communication_deliveries
    ADD CONSTRAINT booking_communication_deliveries_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.business_directives
    ADD CONSTRAINT business_directives_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.channel_endpoints
    ADD CONSTRAINT channel_endpoints_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.commitments
    ADD CONSTRAINT commitments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.communication_sample_attempts
    ADD CONSTRAINT communication_sample_attempts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.consent_records
    ADD CONSTRAINT consent_records_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.contact_card_stages
    ADD CONSTRAINT contact_card_stages_pkey PRIMARY KEY (chat_id);

ALTER TABLE ONLY comms.conversation_contexts
    ADD CONSTRAINT conversation_contexts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.conversation_events
    ADD CONSTRAINT conversation_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.conversation_needs
    ADD CONSTRAINT conversation_needs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.conversation_participants
    ADD CONSTRAINT conversation_participants_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.conversations
    ADD CONSTRAINT conversations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.crew_members
    ADD CONSTRAINT crew_members_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.customer_communication_overrides
    ADD CONSTRAINT customer_communication_overrides_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.customer_dossiers
    ADD CONSTRAINT customer_dossiers_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.customer_memory_entries
    ADD CONSTRAINT customer_memory_entries_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.customer_sends
    ADD CONSTRAINT customer_sends_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.email_reply_routes
    ADD CONSTRAINT email_reply_routes_pkey PRIMARY KEY (code);

ALTER TABLE ONLY comms.free_agent_reply_slots
    ADD CONSTRAINT free_agent_reply_slots_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.import_files
    ADD CONSTRAINT import_files_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.import_items
    ADD CONSTRAINT import_items_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.import_runs
    ADD CONSTRAINT import_runs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.inbound_reactions
    ADD CONSTRAINT inbound_reactions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.inbox_task_events
    ADD CONSTRAINT inbox_task_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.inbox_tasks
    ADD CONSTRAINT inbox_tasks_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.independence_review_requests
    ADD CONSTRAINT independence_review_requests_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.map_links
    ADD CONSTRAINT map_links_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.message_attachments
    ADD CONSTRAINT message_attachments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.messages
    ADD CONSTRAINT messages_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.outbound_queue_items
    ADD CONSTRAINT outbound_queue_items_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.plan_offers
    ADD CONSTRAINT plan_offers_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.prospect_customers
    ADD CONSTRAINT prospect_customers_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.prospect_route_plans
    ADD CONSTRAINT prospect_route_plans_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.prospect_sample_quotes
    ADD CONSTRAINT prospect_sample_quotes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.provider_parent_links
    ADD CONSTRAINT provider_parent_links_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.provider_preferences
    ADD CONSTRAINT provider_preferences_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.provider_signup_drafts
    ADD CONSTRAINT provider_signup_drafts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.receipt_deliveries
    ADD CONSTRAINT receipt_deliveries_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.settings_change_log
    ADD CONSTRAINT settings_change_log_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.storefront_lead_receipts
    ADD CONSTRAINT storefront_lead_receipts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.suppressions
    ADD CONSTRAINT suppressions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.transport_ledger
    ADD CONSTRAINT transport_ledger_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.usage_ledger
    ADD CONSTRAINT usage_ledger_pkey PRIMARY KEY (id);

ALTER TABLE ONLY comms.usage_rollups
    ADD CONSTRAINT usage_rollups_pkey PRIMARY KEY (id);

CREATE INDEX actors_email_idx ON comms.actors USING btree (email);

CREATE UNIQUE INDEX actors_email_key ON comms.actors USING btree (email);

CREATE INDEX actors_phone_e164_idx ON comms.actors USING btree (phone_e164);

CREATE UNIQUE INDEX actors_phone_e164_key ON comms.actors USING btree (phone_e164);

CREATE INDEX actors_tenant_id_kind_idx ON comms.actors USING btree (tenant_id, kind);

CREATE INDEX age_transition_events_provider_profile_id_idx ON comms.age_transition_events USING btree (provider_profile_id);

CREATE INDEX assistant_todo_item_states_tenant_id_defer_until_idx ON comms.assistant_todo_item_states USING btree (tenant_id, defer_until);

CREATE UNIQUE INDEX assistant_todo_item_states_tenant_id_item_key_key ON comms.assistant_todo_item_states USING btree (tenant_id, item_key);

CREATE UNIQUE INDEX booking_calendar_invites_booking_id_key ON comms.booking_calendar_invites USING btree (booking_id);

CREATE INDEX booking_calendar_invites_tenant_id_created_at_idx ON comms.booking_calendar_invites USING btree (tenant_id, created_at);

CREATE INDEX booking_communication_deliveries_message_id_idx ON comms.booking_communication_deliveries USING btree (message_id);

CREATE UNIQUE INDEX booking_communication_deliveries_queue_item_id_key ON comms.booking_communication_deliveries USING btree (queue_item_id);

CREATE UNIQUE INDEX booking_communication_deliveries_tenant_id_booking_id_control_i ON comms.booking_communication_deliveries USING btree (tenant_id, booking_id, control_id);

CREATE INDEX booking_communication_deliveries_tenant_id_booking_id_idx ON comms.booking_communication_deliveries USING btree (tenant_id, booking_id);

CREATE INDEX business_directives_tenant_id_scope_idx ON comms.business_directives USING btree (tenant_id, scope);

CREATE INDEX business_directives_tenant_id_valid_until_idx ON comms.business_directives USING btree (tenant_id, valid_until);

CREATE UNIQUE INDEX channel_endpoints_channel_address_key ON comms.channel_endpoints USING btree (channel, address);

CREATE INDEX channel_endpoints_tenant_id_channel_active_idx ON comms.channel_endpoints USING btree (tenant_id, channel, active);

CREATE INDEX commitments_tenant_id_customer_actor_id_status_idx ON comms.commitments USING btree (tenant_id, customer_actor_id, status);

CREATE INDEX commitments_tenant_id_status_created_at_idx ON comms.commitments USING btree (tenant_id, status, created_at);

CREATE UNIQUE INDEX communication_sample_attempts_tenant_id_control_id_dedupe_bucke ON comms.communication_sample_attempts USING btree (tenant_id, control_id, dedupe_bucket);

CREATE INDEX communication_sample_attempts_tenant_id_created_at_idx ON comms.communication_sample_attempts USING btree (tenant_id, created_at);

CREATE INDEX consent_records_provider_profile_id_idx ON comms.consent_records USING btree (provider_profile_id);

CREATE UNIQUE INDEX conversation_contexts_conversation_id_key ON comms.conversation_contexts USING btree (conversation_id);

CREATE INDEX conversation_events_tenant_id_created_at_idx ON comms.conversation_events USING btree (tenant_id, created_at);

CREATE INDEX conversation_events_tenant_id_customer_actor_id_created_at_idx ON comms.conversation_events USING btree (tenant_id, customer_actor_id, created_at);

CREATE INDEX conversation_needs_conversation_id_status_idx ON comms.conversation_needs USING btree (conversation_id, status);

CREATE INDEX conversation_participants_actor_id_idx ON comms.conversation_participants USING btree (actor_id);

CREATE INDEX conversation_participants_conversation_id_removed_at_idx ON comms.conversation_participants USING btree (conversation_id, removed_at);

CREATE INDEX conversation_participants_email_removed_at_idx ON comms.conversation_participants USING btree (email, removed_at);

CREATE INDEX conversation_participants_phone_e164_removed_at_idx ON comms.conversation_participants USING btree (phone_e164, removed_at);

CREATE INDEX conversations_agentmail_thread_id_idx ON comms.conversations USING btree (agentmail_thread_id);

CREATE UNIQUE INDEX conversations_agentmail_thread_id_key ON comms.conversations USING btree (agentmail_thread_id);

CREATE INDEX conversations_blooio_sid_idx ON comms.conversations USING btree (blooio_sid);

CREATE UNIQUE INDEX conversations_blooio_sid_key ON comms.conversations USING btree (blooio_sid);

CREATE INDEX conversations_tenant_id_mode_idx ON comms.conversations USING btree (tenant_id, mode);

CREATE UNIQUE INDEX crew_members_tenant_id_actor_id_key ON comms.crew_members USING btree (tenant_id, actor_id);

CREATE UNIQUE INDEX customer_communication_overrides_tenant_id_customer_id_control_ ON comms.customer_communication_overrides USING btree (tenant_id, customer_id, control_id);

CREATE INDEX customer_communication_overrides_tenant_id_customer_id_idx ON comms.customer_communication_overrides USING btree (tenant_id, customer_id);

CREATE INDEX customer_dossiers_refreshed_at_idx ON comms.customer_dossiers USING btree (refreshed_at);

CREATE UNIQUE INDEX customer_dossiers_tenant_id_customer_actor_id_key ON comms.customer_dossiers USING btree (tenant_id, customer_actor_id);

CREATE INDEX customer_memory_entries_source_message_id_idx ON comms.customer_memory_entries USING btree (source_message_id);

CREATE INDEX customer_memory_entries_tenant_id_booking_id_idx ON comms.customer_memory_entries USING btree (tenant_id, booking_id);

CREATE INDEX customer_memory_entries_tenant_id_category_idx ON comms.customer_memory_entries USING btree (tenant_id, category);

CREATE INDEX customer_memory_entries_tenant_id_crew_member_id_idx ON comms.customer_memory_entries USING btree (tenant_id, crew_member_id);

CREATE INDEX customer_memory_entries_tenant_id_customer_actor_id_valid_u_idx ON comms.customer_memory_entries USING btree (tenant_id, customer_actor_id, valid_until);

CREATE INDEX customer_sends_status_send_at_idx ON comms.customer_sends USING btree (status, send_at);

CREATE INDEX customer_sends_tenant_id_booking_id_kind_status_idx ON comms.customer_sends USING btree (tenant_id, booking_id, kind, status);

CREATE INDEX customer_sends_tenant_id_dedupe_key_created_at_idx ON comms.customer_sends USING btree (tenant_id, dedupe_key, created_at);

CREATE INDEX customer_sends_tenant_id_recipient_created_at_idx ON comms.customer_sends USING btree (tenant_id, recipient, created_at);

CREATE INDEX email_reply_routes_recipient_email_created_at_idx ON comms.email_reply_routes USING btree (recipient_email, created_at);

CREATE UNIQUE INDEX free_agent_reply_slots_tenant_id_lead_key_key ON comms.free_agent_reply_slots USING btree (tenant_id, lead_key);

CREATE UNIQUE INDEX free_agent_reply_slots_tenant_id_month_key_slot_key ON comms.free_agent_reply_slots USING btree (tenant_id, month_key, slot);

CREATE INDEX import_files_run_id_idx ON comms.import_files USING btree (run_id);

CREATE INDEX import_files_tenant_id_idx ON comms.import_files USING btree (tenant_id);

CREATE UNIQUE INDEX import_items_run_id_key_key ON comms.import_items USING btree (run_id, key);

CREATE INDEX import_items_run_id_kind_decision_idx ON comms.import_items USING btree (run_id, kind, decision);

CREATE INDEX import_items_tenant_id_idx ON comms.import_items USING btree (tenant_id);

CREATE INDEX import_runs_status_purge_after_idx ON comms.import_runs USING btree (status, purge_after);

CREATE INDEX import_runs_tenant_id_created_at_idx ON comms.import_runs USING btree (tenant_id, created_at);

CREATE UNIQUE INDEX inbound_reactions_dedupe ON comms.inbound_reactions USING btree (external_message_id, sender_phone, reaction, action, part_index);

CREATE INDEX inbox_task_events_task_id_created_at_idx ON comms.inbox_task_events USING btree (task_id, created_at);

CREATE INDEX inbox_task_events_tenant_id_created_at_idx ON comms.inbox_task_events USING btree (tenant_id, created_at);

CREATE INDEX inbox_tasks_tenant_id_referenced_conversation_id_kind_status_id ON comms.inbox_tasks USING btree (tenant_id, referenced_conversation_id, kind, status);

CREATE INDEX inbox_tasks_tenant_id_status_created_at_idx ON comms.inbox_tasks USING btree (tenant_id, status, created_at);

CREATE INDEX inbox_tasks_tenant_id_status_resolved_at_idx ON comms.inbox_tasks USING btree (tenant_id, status, resolved_at);

CREATE INDEX independence_review_requests_status_created_at_idx ON comms.independence_review_requests USING btree (status, created_at);

CREATE UNIQUE INDEX map_links_code_key ON comms.map_links USING btree (code);

CREATE UNIQUE INDEX map_links_tenant_id_query_key ON comms.map_links USING btree (tenant_id, query);

CREATE INDEX message_attachments_message_id_idx ON comms.message_attachments USING btree (message_id);

CREATE INDEX messages_agentmail_message_id_idx ON comms.messages USING btree (agentmail_message_id);

CREATE UNIQUE INDEX messages_agentmail_message_id_key ON comms.messages USING btree (agentmail_message_id);

CREATE INDEX messages_blooio_message_sid_idx ON comms.messages USING btree (blooio_message_sid);

CREATE UNIQUE INDEX messages_blooio_message_sid_key ON comms.messages USING btree (blooio_message_sid);

CREATE INDEX messages_conversation_id_created_at_idx ON comms.messages USING btree (conversation_id, created_at);

CREATE INDEX outbound_queue_items_status_scheduled_for_idx ON comms.outbound_queue_items USING btree (status, scheduled_for);

CREATE UNIQUE INDEX plan_offers_booking_id_key ON comms.plan_offers USING btree (booking_id);

CREATE INDEX plan_offers_tenant_id_customer_phone_asked_at_idx ON comms.plan_offers USING btree (tenant_id, customer_phone, asked_at);

CREATE INDEX prospect_customers_draft_id_idx ON comms.prospect_customers USING btree (draft_id);

CREATE INDEX prospect_route_plans_draft_id_created_at_idx ON comms.prospect_route_plans USING btree (draft_id, created_at);

CREATE UNIQUE INDEX prospect_route_plans_token_key ON comms.prospect_route_plans USING btree (token);

CREATE INDEX prospect_sample_quotes_draft_id_idx ON comms.prospect_sample_quotes USING btree (draft_id);

CREATE UNIQUE INDEX prospect_sample_quotes_token_key ON comms.prospect_sample_quotes USING btree (token);

CREATE INDEX provider_parent_links_provider_profile_id_active_idx ON comms.provider_parent_links USING btree (provider_profile_id, active);

CREATE UNIQUE INDEX provider_preferences_onboarding_carousel_message_sid_key ON comms.provider_preferences USING btree (onboarding_carousel_message_sid);

CREATE UNIQUE INDEX provider_preferences_tenant_id_key ON comms.provider_preferences USING btree (tenant_id);

CREATE UNIQUE INDEX provider_signup_drafts_customers_token_key ON comms.provider_signup_drafts USING btree (customers_token);

CREATE UNIQUE INDEX provider_signup_drafts_phone_e164_key ON comms.provider_signup_drafts USING btree (phone_e164);

CREATE UNIQUE INDEX provider_signup_drafts_reviews_card_token_key ON comms.provider_signup_drafts USING btree (reviews_card_token);

CREATE UNIQUE INDEX provider_signup_drafts_signup_token_hash_key ON comms.provider_signup_drafts USING btree (signup_token_hash);

CREATE INDEX receipt_deliveries_tenant_id_created_at_idx ON comms.receipt_deliveries USING btree (tenant_id, created_at);

CREATE UNIQUE INDEX receipt_deliveries_tenant_id_invoice_id_payment_transition_id_k ON comms.receipt_deliveries USING btree (tenant_id, invoice_id, payment_transition_id);

CREATE INDEX settings_change_log_tenant_id_created_at_idx ON comms.settings_change_log USING btree (tenant_id, created_at);

CREATE UNIQUE INDEX storefront_lead_receipts_tenant_id_lead_id_key ON comms.storefront_lead_receipts USING btree (tenant_id, lead_id);

CREATE UNIQUE INDEX suppressions_tenant_id_channel_address_key ON comms.suppressions USING btree (tenant_id, channel, address);

CREATE INDEX transport_ledger_external_id_idx ON comms.transport_ledger USING btree (external_id);

CREATE INDEX transport_ledger_tenant_id_created_at_idx ON comms.transport_ledger USING btree (tenant_id, created_at);

CREATE INDEX usage_ledger_conversation_id_idx ON comms.usage_ledger USING btree (conversation_id);

CREATE INDEX usage_ledger_tenant_id_created_at_idx ON comms.usage_ledger USING btree (tenant_id, created_at);

CREATE UNIQUE INDEX usage_rollups_tenant_id_period_start_key ON comms.usage_rollups USING btree (tenant_id, period_start);

ALTER TABLE ONLY comms.customer_dossiers
    ADD CONSTRAINT customer_dossiers_customer_actor_id_fkey FOREIGN KEY (customer_actor_id) REFERENCES comms.actors(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY comms.inbox_task_events
    ADD CONSTRAINT inbox_task_events_task_id_fkey FOREIGN KEY (task_id) REFERENCES comms.inbox_tasks(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY comms.prospect_customers
    ADD CONSTRAINT prospect_customers_draft_id_fkey FOREIGN KEY (draft_id) REFERENCES comms.provider_signup_drafts(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY comms.prospect_route_plans
    ADD CONSTRAINT prospect_route_plans_draft_id_fkey FOREIGN KEY (draft_id) REFERENCES comms.provider_signup_drafts(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY comms.prospect_sample_quotes
    ADD CONSTRAINT prospect_sample_quotes_draft_id_fkey FOREIGN KEY (draft_id) REFERENCES comms.provider_signup_drafts(id) ON UPDATE CASCADE ON DELETE CASCADE;

