// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
// Generated from openapi.json.

export interface paths {
    "/v1/engines": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listEngines"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/health": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getHealth"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listWorkspaces"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getWorkspace"];
        put: operations["putWorkspace"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}/tests": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listTests"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/memory": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listWorkspaceMemory"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/memory/context": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getWorkspaceMemoryContext"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/memory/{memoryId}/versions/{revision}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put: operations["saveWorkspaceMemoryVersion"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/memory/eligible-facts": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Read current approved Workspace facts for planning */
        get: operations["listWorkspaceEligibleFacts"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/memory/eligible-skills": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List current approved Workspace skill revisions */
        get: operations["listWorkspaceEligibleSkills"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/test-accounts": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listWorkspaceTestAccounts"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/test-accounts/{accountId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put: operations["putWorkspaceTestAccount"];
        post?: never;
        delete: operations["revokeWorkspaceTestAccount"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}/memory": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listMemory"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}/runs": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listRuns"];
        put?: never;
        post: operations["admitRun"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}/runs/summaries": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listRunSummaries"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}/runs/{runId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getRun"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}/runs/{runId}/events": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getRunEvents"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}/runs/{runId}/cancel": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["requestCancellation"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}/runs/{runId}/receipt": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getReceipt"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}/runs/{runId}/evidence/{evidenceId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getEvidence"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put: operations["putProject"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}/tests/{testId}/versions/{revision}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Read an immutable Test revision */
        get: operations["getTestVersion"];
        put: operations["saveTestVersion"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}/memory/{memoryId}/versions/{revision}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put: operations["saveMemoryVersion"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/runs/{runId}/location": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["resolveLocalRun"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}/test-accounts": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listTestAccounts"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}/test-accounts/{accountId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put: operations["putTestAccount"];
        post?: never;
        delete: operations["revokeTestAccount"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}/memory/skill-proposals": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Submit a generated skill for Project review */
        post: operations["proposeSkill"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}/memory/eligible-skills": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List current approved skill revisions available for selection in this Project */
        get: operations["listEligibleSkills"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}/memory/eligible-facts": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Read current approved Project facts for planning */
        get: operations["listEligibleFacts"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}/pr-diff-runs": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["admitPreparedPrDiff"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}/test-groups": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listTestGroups"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}/test-groups/{groupId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put: operations["putTestGroup"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}/tests/{testId}/group": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put: operations["assignTestGroup"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}/tests/{testId}/handoff-preview": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["previewTestStepHandoff"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/workspaces/{workspaceId}/projects/{projectId}/tests/{testId}/handoff-mappings": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listTestStepHandoffMappings"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/bugs": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listProjectBugs"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/bugs/{bugId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getProjectBug"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch: operations["triageProjectBug"];
        trace?: never;
    };
    "/v1/projects/{projectId}/bugs/{bugId}/fix": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["dispatchProjectBugFix"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/settings/bugs": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch: operations["updateProjectBugSettings"];
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        Workspace: {
            id: string;
            name: string;
        };
        Project: {
            id: string;
            workspaceId: string;
            name: string;
            /** Format: uri */
            origin: string;
        };
        ContextSource: {
            /** Format: uri */
            url: string;
            excerpt: string;
            digest: string;
            /** Format: date-time */
            observedAt: string;
        };
        Memory: {
            id: string;
            workspaceId: string;
            projectId?: string;
            /** @enum {string} */
            scope?: "workspace" | "project";
            revision: number;
            /** @enum {string} */
            state: "proposed" | "approved" | "superseded" | "archived";
            text: string;
            sources: components["schemas"]["ContextSource"][];
            provenance?: {
                testId: string;
                testRevision: number;
                runId?: string;
                attemptId?: string;
            };
            /**
             * @description A Hermes-generated skill held as Project data. Omitted for ordinary Memory facts.
             * @enum {string}
             */
            kind?: "hermes_skill";
            /** @description Target user persona or actor role across Web, Mobile, Desktop, or API surfaces. */
            userPersona?: string;
            /**
             * @description Distinguishes business/product intent from technical/execution intent.
             * @enum {string}
             */
            intentLayer?: "business_intent" | "technical_intent";
            /** @description User journeys or saved Tests governed or verified by this Memory. */
            flows?: string[];
        };
        Adapter: {
            name: string;
            version: string;
            /** @enum {string} */
            target: "web" | "android" | "ios" | "desktop";
            capabilities: ("navigate" | "assertText" | "live" | "replay" | "screenshot")[];
        };
        Candidate: {
            revision: string;
            artifactDigest: string;
            /** Format: uri */
            previewUrl: string;
        };
        ExpectedStep: {
            id: string;
            label: string;
            /** Format: uri */
            url: string;
            expectedText: string;
            source: components["schemas"]["ContextSource"];
        };
        TestVersion: {
            id: string;
            workspaceId: string;
            projectId: string;
            revision: number;
            name: string;
            contextDigest: string;
            steps: components["schemas"]["ExpectedStep"][];
            memoryRevisions: {
                id: string;
                revision: number;
            }[];
            testAccountId?: string;
            continueOnAssertionFailure?: boolean;
        };
        TestVersionSummary: {
            id: string;
            projectId: string;
            revision: number;
            name: string;
            memoryRevisions: {
                id: string;
                revision: number;
            }[];
            testAccountId?: string;
        };
        WorkspaceMemoryContext: {
            memories: components["schemas"]["Memory"][];
            testAccounts: components["schemas"]["TestAccount"][];
            tests: components["schemas"]["TestVersionSummary"][];
            provenanceRunProjects: {
                [key: string]: string;
            };
        };
        Engine: {
            name: string;
            version: string;
            adapter: components["schemas"]["Adapter"];
        };
        Spend: {
            /** @enum {string} */
            unit: "run";
            units: number;
            reservationId: string;
        };
        Admission: {
            workspaceId: string;
            projectId: string;
            testId: string;
            testRevision: number;
            contextDigest: string;
            memoryRevisions: {
                id: string;
                revision: number;
            }[];
            candidate: components["schemas"]["Candidate"];
            engine: components["schemas"]["Engine"];
            spend: components["schemas"]["Spend"];
            idempotencyKey: string;
            testAccountId?: string;
            continueOnAssertionFailure?: boolean;
        };
        Step: {
            id: string;
            sequence: number;
            label: string;
            expected: string;
            /** @enum {string} */
            status: "pending" | "running" | "passed" | "failed" | "error" | "skipped" | "unknown";
            observed?: string;
            evidenceIds: string[];
            /** @description Milliseconds from the start of this attempt's replay recording to the start of this step, measured on the runner's recording clock. Omitted when no replay was recording; older Runs omit it. */
            replayOffsetMs?: number;
            /** @description Structured e2e substep rows recorded while executing this step. */
            substeps?: components["schemas"]["StepSubstep"][];
        };
        StepSubstep: {
            id: string;
            /** @enum {string} */
            kind: "action" | "assertion";
            /** @enum {string} */
            type: "CLICK" | "TYPE" | "WAIT" | "SCROLL" | "NAVIGATE" | "CAPTURE_SCREENSHOT" | "ASSERT";
            summary: string;
            /** @enum {string} */
            status: "PASSED" | "FAILED" | "SKIPPED" | "ERROR";
            /** @enum {string} */
            source?: "model" | "engine" | "observation" | "poll" | "policy" | "schema" | "navigation" | "tool-proposal" | "other" | "cache" | "report" | "check" | "logs" | "attempt";
            /** @enum {string} */
            tag?: "model" | "action" | "screen" | "poll" | "policy" | "reply" | "app" | "tool" | "e2e" | "replay" | "report" | "check" | "log" | "attempt";
            /** @enum {string} */
            decision?: "allowed" | "denied";
            tookMs?: number;
            tokens?: {
                input: number;
                output: number;
            };
            cacheReadTokens?: number;
            cacheWriteTokens?: number;
            screenDiff?: string;
            /** @enum {string} */
            liveActivity?: "observe" | "model" | "action" | "replay";
            code?: string;
            reasoning?: string;
            reason?: string;
            expectation?: string;
            actualSummary?: string;
            startedAtMs?: number | null;
            replayOffsetMs?: number | null;
            judgedFrom?: {
                screenshot: boolean;
                dom: boolean;
                /** @enum {string|null} */
                degraded: "MASKING_UNPROVEN" | "UNSUPPORTED_CAPABILITY" | "PIXEL_TAINTED" | null;
                logs?: null | {
                    match: string;
                    /** @enum {string} */
                    expect: "present" | "absent";
                    inWindow: number;
                    found: number;
                    held: boolean;
                    window: {
                        from: string;
                        to: string;
                    };
                    lines: string[];
                };
            };
            logCheck?: {
                match: string;
                /** @enum {string} */
                expect: "present" | "absent";
                inWindow: number;
                found: number;
                held: boolean;
                window: {
                    from: string;
                    to: string;
                };
                lines: string[];
            };
        };
        Evidence: {
            id: string;
            workspaceId: string;
            projectId: string;
            runId: string;
            attemptId: string;
            stepId?: string;
            /** @enum {string} */
            kind: "screenshot" | "transcript" | "trace" | "video" | "report";
            file: string;
            mediaType: string;
            bytes: number;
            sha256: string;
        };
        Access: {
            url: string;
            /** Format: date-time */
            expiresAt?: string;
        };
        Run: {
            workspaceId: string;
            projectId: string;
            runId: string;
            attemptId: string;
            admission: components["schemas"]["Admission"];
            /** @enum {string} */
            state: "queued" | "running" | "passed" | "failed" | "error" | "cancelled" | "unknown";
            /** Format: date-time */
            createdAt: string;
            /** Format: date-time */
            updatedAt: string;
            steps: components["schemas"]["Step"][];
            evidence: components["schemas"]["Evidence"][];
            /** @enum {string} */
            evidenceState: "pending" | "finalizing" | "ready" | "unavailable" | "unknown";
            /** @enum {string} */
            replayState: "pending" | "ready" | "unavailable" | "expired" | "unknown";
            /** @enum {string} */
            cleanupState: "pending" | "complete" | "error" | "unknown";
            /** @enum {string} */
            receiptState: "pending" | "available" | "unavailable" | "unknown";
            live?: components["schemas"]["Access"];
            replay?: components["schemas"]["Access"];
            lastSequence: number;
            /** @description Exact immutable Memory documents supplied when this worker claimed the Run. Older Runs may omit this record. */
            suppliedMemory?: components["schemas"]["Memory"][];
            handoff?: components["schemas"]["RunHandoffReceipt"];
        };
        RunSummary: {
            workspaceId: string;
            projectId: string;
            runId: string;
            testId: string;
            testRevision: number;
            /** @enum {string} */
            state: "queued" | "running" | "passed" | "failed" | "error" | "cancelled" | "unknown";
            /** Format: date-time */
            createdAt: string;
            /** Format: date-time */
            updatedAt: string;
            candidate: components["schemas"]["Candidate"];
            reportedSteps: number;
            totalSteps: number;
        };
        RunEvent: {
            workspaceId: string;
            projectId: string;
            runId: string;
            attemptId: string;
            sequence: number;
            /** Format: date-time */
            at: string;
            /** @enum {string} */
            type: "admitted" | "started" | "step" | "evidence" | "terminal" | "cleanup" | "receipt" | "replay" | "cancel_requested";
            stepId?: string;
            detail?: string;
        };
        Receipt: {
            /** @constant */
            schemaVersion: "1";
            workspaceId: string;
            projectId: string;
            runId: string;
            attemptId: string;
            admission: components["schemas"]["Admission"];
            /** @enum {string} */
            verdict: "passed" | "failed" | "error" | "cancelled";
            /** Format: date-time */
            finishedAt: string;
            steps: components["schemas"]["Step"][];
            evidence: components["schemas"]["Evidence"][];
            /** @enum {string} */
            cleanup: "complete" | "error";
            /** @enum {string} */
            integrity: "sha256-manifest";
            handoff?: components["schemas"]["RunHandoffReceipt"];
        };
        Problem: {
            code: string;
            message: string;
        };
        WorkspaceView: {
            workspace: components["schemas"]["Workspace"];
            projects: components["schemas"]["Project"][];
        };
        RunLocation: {
            workspaceId: string;
            projectId: string;
            runId: string;
        };
        TestAccountInput: {
            id: string;
            workspaceId: string;
            projectId?: string;
            /** @enum {string} */
            scope?: "workspace" | "project";
            name: string;
            /** Format: uri */
            loginUrl: string;
            allowedOrigins: string[];
            usernameLabel: string;
            passwordLabel: string;
            submitLabel: string;
            identityText: string;
        };
        TestAccount: {
            id: string;
            workspaceId: string;
            projectId?: string;
            /** @enum {string} */
            scope?: "workspace" | "project";
            name: string;
            /** Format: uri */
            loginUrl: string;
            allowedOrigins: string[];
            usernameLabel: string;
            passwordLabel: string;
            submitLabel: string;
            identityText: string;
            revoked: boolean;
        };
        /** @description Proposal-only input. Use a stable ID on retry. The server derives the Test revision and attempt from the scoped source Run. */
        SkillProposal: {
            id: string;
            runId: string;
            text: string;
        };
        PrDiffContext: {
            pr: string;
            diffDigest: string;
            changedFileCount: number;
            uncoveredFileCount: number;
            workspaceId: string;
            projectId: string;
            candidate: components["schemas"]["Candidate"];
            testPins: {
                id: string;
                revision: number;
            }[];
            facts: {
                id: string;
                revision: number;
            }[];
            skills: {
                id: string;
                revision: number;
            }[];
        };
        PreparedDiff: {
            deliveryId: string;
        };
        PrDiffAdmission: {
            pr: string;
            diffDigest: string;
            changedFileCount: number;
            uncoveredFileCount: number;
            revision: string;
            artifactDigest: string;
            skillRevisions?: {
                id: string;
                revision: number;
            }[];
            runs: {
                /** @enum {string} */
                kind: "regression" | "dynamic";
                testId: string;
                testRevision: number;
                runId: string;
                attemptId: string;
                runPath: string;
            }[];
        };
        PrDiffConflict: {
            code: string;
            message: string;
            admittedRunIds?: string[];
        };
        TestGroupInput: {
            name: string;
            description?: string;
        };
        TestGroup: {
            id: string;
            workspaceId: string;
            projectId: string;
            name: string;
            description?: string;
            isDefault: boolean;
            testIds: string[];
            membershipRevisions: {
                [key: string]: number;
            };
        };
        TestGroupAssignment: {
            groupId: string;
            previousGroupId: string;
            previousRevision: number;
        };
        StepHandoffOutputSpec: {
            name: string;
            /** @enum {string} */
            type: "id" | "slug" | "url_path" | "label";
            /** @enum {string} */
            redactionClass: "PUBLIC_IDENTIFIER";
            extractHint: string;
            verifyUrlTemplate?: string;
            pattern?: string;
        };
        StepHandoffCleanupStrategy: {
            /** @enum {string} */
            kind: "NONE" | "API_DELETE" | "UI_STEPS";
            endpointTemplate?: string;
            /** @enum {boolean} */
            reverseOrder: true;
        };
        StepHandoffProvenance: {
            /** @enum {string} */
            plannedBy: "hermes" | "deterministic";
            hermesCalls: number;
            invalidatedMappingId?: string;
            invalidationReason?: string;
            /** Format: date-time */
            plannedAt?: string;
        };
        ValidatedStepHandoffMapping: {
            /** @enum {string} */
            schemaVersion: "step-handoff-mapping.v1";
            mappingId: string;
            workspaceId: string;
            projectId: string;
            consumerTestId: string;
            consumerTestVersion: number;
            prerequisiteSummary: string;
            sourceTestId: string;
            sourceTestName: string;
            sourceTestVersion: number;
            includedStepIds: string[];
            includedStepOrdinalEnd: number;
            omittedStepIds: string[];
            terminalAssertStepId: string;
            requiredAccountRole: string | null;
            allowExistingStateReuse: boolean;
            outputs: components["schemas"]["StepHandoffOutputSpec"][];
            cleanupStrategy: components["schemas"]["StepHandoffCleanupStrategy"];
            provenance: components["schemas"]["StepHandoffProvenance"];
        };
        StepHandoffMappingList: {
            items: components["schemas"]["ValidatedStepHandoffMapping"][];
        };
        StepHandoffTelemetry: {
            hermesCalls: number;
            e2eCacheHits: number;
            actionModelCalls: number;
            freshAssertionsExecuted: number;
        };
        RunHandoffReceipt: {
            /** @enum {string} */
            schemaVersion: "run-handoff-receipt.v1";
            /** @enum {string} */
            mode: "NONE" | "REUSED_EXISTING_STATE" | "EXECUTED_SOURCE_PREFIX" | "BLOCKED";
            statusMessage: string;
            /** @enum {string} */
            blockedCode?: "PREREQUISITE_AMBIGUOUS" | "PREREQUISITE_UNMET" | "CYCLE_REJECTED" | "SCOPE_DENIED" | "INVALID_MAPPING";
            mappingId?: string;
            sourceTestId?: string;
            sourceTestName?: string;
            sourceTestVersion?: number;
            includedStepRange?: {
                start: number;
                end: number;
            };
            omittedStepCount: number;
            verifiedOutputs?: {
                [key: string]: string;
            };
            /** @enum {string} */
            cleanupStatus: "NOT_NEEDED" | "CLEANED_UP" | "CLEANUP_FAILED" | "PENDING";
            cleanupError?: string;
            telemetry: components["schemas"]["StepHandoffTelemetry"];
        };
        StepHandoffCandidateSummary: {
            sourceTestId: string;
            sourceTestName: string;
            sourceTestVersion: number;
            includedStepOrdinalEnd: number;
            reason: string;
        };
        StepHandoffPreviewRequest: {
            testVersion?: number;
            requiredAccountRole?: string | null;
            allowExistingStateReuse?: boolean;
        };
        StepHandoffPreviewResponse: {
            /** @enum {string} */
            status: "RESOLVED" | "PREREQUISITE_AMBIGUOUS" | "PREREQUISITE_UNMET" | "NOT_NEEDED";
            summary: string;
            mapping?: components["schemas"]["ValidatedStepHandoffMapping"];
            candidates?: components["schemas"]["StepHandoffCandidateSummary"][];
        };
        /** @enum {string} */
        BugKind: "ASSERTION_FAILED" | "HTTP_5XX" | "UNCAUGHT_EXCEPTION" | "LATENCY_REGRESSION" | "MEMORY_REGRESSION" | "LAYOUT_INSTABILITY" | "EXPLORE_FINDING" | "PERSONA_AUDIT";
        /** @enum {string} */
        BugCategory: "FUNCTIONAL" | "LATENCY_CPU" | "MEMORY" | "CONSOLE_5XX";
        /** @enum {string} */
        BugSeverity: "P0" | "P1" | "P2" | "P3";
        /** @enum {string} */
        BugStateGroup: "TRIAGE" | "OPEN" | "FIXING" | "DRAFT_PR" | "RESOLVED" | "IGNORED";
        /** @enum {string} */
        BugIgnoreReason: "DUPLICATE" | "SNOOZED" | "WONT_FIX";
        BugPerformanceMetrics: {
            inpMs?: number;
            totalBlockingTimeMs?: number;
            stepSettleMs?: number;
            apiTtfbMs?: number;
            slowestRequest?: {
                method: string;
                path: string;
                status: number;
                durationMs: number;
            };
            loafCulpritScript?: string;
            clsScore?: number;
            layoutThrashMs?: number;
        };
        BugMemoryMetrics: {
            jsHeapUsedMb?: number;
            peakHeapMb?: number;
            retainedHeapDeltaMb?: number;
            domNodes?: number;
            domNodesDelta?: number;
            jsEventListeners?: number;
        };
        BugEvidencePacket: {
            /** @enum {string} */
            schemaVersion: "bug-evidence-packet.v1";
            kind: components["schemas"]["BugKind"];
            category: components["schemas"]["BugCategory"];
            severity: components["schemas"]["BugSeverity"];
            title: string;
            summary?: string;
            fingerprint: string;
            stepId?: string;
            stepSequence: number;
            stepLabel: string;
            observedUrlPath?: string;
            replayOffsetMs?: number;
            replayWindowMs?: number[];
            performance?: components["schemas"]["BugPerformanceMetrics"];
            memory?: components["schemas"]["BugMemoryMetrics"];
            consoleLines: string[];
            networkLines: string[];
            screenshotEvidenceId?: string;
            videoEvidenceId?: string;
        };
        ProjectBug: {
            id: string;
            workspaceId: string;
            projectId: string;
            projectKey: string;
            fingerprint: string;
            kind: components["schemas"]["BugKind"];
            category: components["schemas"]["BugCategory"];
            severity: components["schemas"]["BugSeverity"];
            title: string;
            summary?: string | null;
            stateGroup: components["schemas"]["BugStateGroup"];
            ignoreReason?: components["schemas"]["BugIgnoreReason"] | null;
            /** Format: date-time */
            snoozedUntil?: string | null;
            duplicateOfBugId?: string | null;
            /** @enum {string} */
            source: "PR_RUN" | "MAIN_RUN" | "SCHEDULE" | "HUNT" | "PERSONA_AUDIT" | "MANUAL";
            prNumber?: number | null;
            testId?: string | null;
            assertionStepId?: string | null;
            firstSeenRunId?: string | null;
            lastSeenRunId?: string | null;
            occurrencesCount: number;
            regressedCount: number;
            latestEvidence: components["schemas"]["BugEvidencePacket"];
            activeFixJobId?: string | null;
            draftPrNumber?: number | null;
            draftPrUrl?: string | null;
            /** Format: date-time */
            createdAt: string;
            /** Format: date-time */
            updatedAt: string;
        };
        ProjectBugOccurrence: {
            id: string;
            bugId: string;
            runId?: string | null;
            attempt?: number | null;
            prNumber?: number | null;
            commitSha?: string | null;
            /** Format: date-time */
            observedAt: string;
            evidence: components["schemas"]["BugEvidencePacket"];
        };
        ProjectBugList: {
            items: components["schemas"]["ProjectBug"][];
            counts: {
                triage: number;
                open: number;
                fixing: number;
                draftPr: number;
                resolved: number;
                ignored: number;
            };
            settings: components["schemas"]["ProjectBugSettings"];
        };
        ProjectBugDetail: {
            bug: components["schemas"]["ProjectBug"];
            occurrences: components["schemas"]["ProjectBugOccurrence"][];
        };
        ProjectBugTriageInput: {
            /** @enum {string} */
            action: "accept" | "ignore" | "snooze" | "mark_duplicate" | "resolve" | "reopen";
            /** Format: date-time */
            snoozedUntil?: string;
            duplicateOfBugId?: string;
            severity?: components["schemas"]["BugSeverity"];
        };
        ProjectBugFixInput: {
            /** @enum {string} */
            targetMode?: "PR_HEAD" | "DEFAULT_BRANCH";
        };
        ProjectBugFixResponse: {
            bug: components["schemas"]["ProjectBug"];
            fixJobId?: string | null;
            workflowId: string;
            /** @enum {string} */
            status: "WORKFLOW_STARTED" | "LOCAL_HANDOFF_READY";
        };
        ProjectBugSettings: {
            continueOnAssertionFailure: boolean;
            autoFixP0P1PrRegressions: boolean;
        };
        /** @enum {string} */
        DesktopTargetProfile: "desktop-linux-1440x900" | "desktop-macos-arm64";
        /** @enum {string} */
        BuildSourceType: "local_upload" | "firebase_app_distribution" | "apple_testflight";
        CustomDesktopTarget: {
            profileId: components["schemas"]["DesktopTargetProfile"];
            /** @enum {string} */
            os: "macos" | "linux";
            /** @enum {string} */
            arch: "arm64" | "x64";
            osVersion?: string;
            bundleId?: string;
            /** @enum {string} */
            buildFormat?: ".dmg" | ".app.zip" | ".pkg" | ".html" | ".zip";
            buildSource?: components["schemas"]["BuildSourceType"];
            displayScale?: number;
            resolution?: {
                width: number;
                height: number;
            };
        };
        MacosShutoffReceipt: {
            /** @constant */
            schemaVersion: "macos-shutoff-receipt.v1";
            pollingStopped: boolean;
            drainedInFlightRuns: number;
            timedOut: boolean;
            /** @enum {string} */
            odrSweepStatus: "verified" | "failed";
            /** @enum {string} */
            action: "sleep" | "shutdown";
            executed: boolean;
            /** Format: date-time */
            startedAt: string;
            /** Format: date-time */
            completedAt: string;
        };
    };
    responses: never;
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
    listEngines: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Configured engine choices for this host; availability is checked again at execution. */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Engine"][];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    getHealth: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @enum {string} */
                        status: "ok";
                    };
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    listWorkspaces: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Workspace"][];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    getWorkspace: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["WorkspaceView"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    putWorkspace: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["Workspace"];
            };
        };
        responses: {
            /** @description Created, or the identical resource already exists */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Workspace"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    listTests: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TestVersion"][];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    listWorkspaceMemory: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Memory"][];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    getWorkspaceMemoryContext: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Workspace Memory, Test Accounts, slim Test revision metadata without steps, and provenance Run project map */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["WorkspaceMemoryContext"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    saveWorkspaceMemoryVersion: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                memoryId: string;
                revision: number;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["Memory"];
            };
        };
        responses: {
            /** @description Created, or the identical resource already exists */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Memory"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    listWorkspaceEligibleFacts: {
        parameters: {
            query?: {
                id?: string;
            };
            header?: never;
            path: {
                workspaceId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Memory"][];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    listWorkspaceEligibleSkills: {
        parameters: {
            query?: {
                id?: string;
            };
            header?: never;
            path: {
                workspaceId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Memory"][];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    listWorkspaceTestAccounts: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TestAccount"][];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    putWorkspaceTestAccount: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                accountId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["TestAccountInput"];
            };
        };
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TestAccount"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    revokeWorkspaceTestAccount: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                accountId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TestAccount"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    listMemory: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Memory"][];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    listRuns: {
        parameters: {
            query?: {
                idempotencyKey?: string;
                testId?: string;
                limit?: number;
                offset?: number;
                before?: string;
                latestPerTest?: "true" | "false";
            };
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Run"][];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    admitRun: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["Admission"];
            };
        };
        responses: {
            /** @description Successful response */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Run"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    listRunSummaries: {
        parameters: {
            query?: {
                testId?: string;
                limit?: number;
                offset?: number;
                before?: string;
                latestPerTest?: "true" | "false";
            };
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RunSummary"][];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    getRun: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
                runId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Run"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    getRunEvents: {
        parameters: {
            query?: {
                /** @description Exclusive sequence cursor. Read the current Run again after reconnect. */
                after?: number;
            };
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
                runId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RunEvent"][];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    requestCancellation: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
                runId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful response */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Run"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    getReceipt: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
                runId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Receipt"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    getEvidence: {
        parameters: {
            query?: never;
            header?: {
                /** @description Optional single bytes range for a playable asset. */
                Range?: string;
            };
            path: {
                workspaceId: string;
                projectId: string;
                runId: string;
                evidenceId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/octet-stream": string;
                    "image/png": string;
                    "video/webm": string;
                    "video/mp4": string;
                };
            };
            /** @description Partial scoped artifact content */
            206: {
                headers: {
                    "Content-Range"?: string;
                    [name: string]: unknown;
                };
                content: {
                    "application/octet-stream": string;
                    "image/png": string;
                    "video/webm": string;
                    "video/mp4": string;
                };
            };
            /** @description Requested byte range is not satisfiable */
            416: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    putProject: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["Project"];
            };
        };
        responses: {
            /** @description Created, or the identical resource already exists */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Project"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    getTestVersion: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
                testId: string;
                revision: number;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The requested Test revision */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TestVersion"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    saveTestVersion: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
                testId: string;
                revision: number;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["TestVersion"];
            };
        };
        responses: {
            /** @description Created, or the identical resource already exists */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TestVersion"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    saveMemoryVersion: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
                memoryId: string;
                revision: number;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["Memory"];
            };
        };
        responses: {
            /** @description Created, or the identical resource already exists */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Memory"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    resolveLocalRun: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                runId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Resolve a local Run deep link within the caller's allowed Workspaces */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RunLocation"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    listTestAccounts: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TestAccount"][];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    putTestAccount: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
                accountId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["TestAccountInput"];
            };
        };
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TestAccount"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    revokeTestAccount: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
                accountId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TestAccount"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    proposeSkill: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SkillProposal"];
            };
        };
        responses: {
            /** @description Created, or the identical resource already exists */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Memory"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    listEligibleSkills: {
        parameters: {
            query?: {
                id?: string;
            };
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Memory"][];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    listEligibleFacts: {
        parameters: {
            query?: {
                id?: string;
            };
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Memory"][];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    admitPreparedPrDiff: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PreparedDiff"];
            };
        };
        responses: {
            /** @description Successful response */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PrDiffAdmission"];
                };
            };
            /** @description Coverage is ineligible. An incomplete delivery can include previously admitted Run IDs in this Project. */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PrDiffConflict"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    listTestGroups: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TestGroup"][];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    putTestGroup: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
                groupId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["TestGroupInput"];
            };
        };
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TestGroup"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    assignTestGroup: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
                testId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["TestGroupAssignment"];
            };
        };
        responses: {
            /** @description Successful response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TestGroupAssignment"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    previewTestStepHandoff: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
                testId: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["StepHandoffPreviewRequest"];
            };
        };
        responses: {
            /** @description Resolved or blocked prerequisite handoff preview */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["StepHandoffPreviewResponse"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    listTestStepHandoffMappings: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                workspaceId: string;
                projectId: string;
                testId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Validated step-handoff mappings for the consumer Test */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["StepHandoffMappingList"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    listProjectBugs: {
        parameters: {
            query?: {
                stateGroup?: components["schemas"]["BugStateGroup"];
                category?: components["schemas"]["BugCategory"];
                severity?: components["schemas"]["BugSeverity"];
            };
            header?: never;
            path: {
                projectId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Project bugs matching optional filters */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProjectBugList"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    getProjectBug: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                bugId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Project bug with occurrence history */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProjectBugDetail"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    triageProjectBug: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                bugId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ProjectBugTriageInput"];
            };
        };
        responses: {
            /** @description Updated Project bug */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProjectBug"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    dispatchProjectBugFix: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                bugId: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["ProjectBugFixInput"];
            };
        };
        responses: {
            /** @description Verified Fix Temporal workflow started for the Project bug */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProjectBugFixResponse"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    updateProjectBugSettings: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ProjectBugSettings"];
            };
        };
        responses: {
            /** @description Updated Project bug & run execution settings */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProjectBugSettings"];
                };
            };
            /** @description Request failed */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
}
