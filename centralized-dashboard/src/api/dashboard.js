import { apiRequest } from './client.js';

function withQuery(endpoint, params = {}) {
    const query = new URLSearchParams();

    Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== '') {
            query.set(key, String(value));
        }
    });

    const suffix = query.toString();
    return suffix ? `${endpoint}?${suffix}` : endpoint;
}

export async function getDashboard(
    role,
    { days = 30, page = 1, organizationId, teamId, signal } = {}
) {
    const scopeParams = {
        ...(organizationId ? { organizationId } : {}),
        ...(teamId ? { teamId } : {})
    };

    const requests = {
        summary: withQuery('/dashboard/summary', scopeParams),
        ...(role !== 'client'
            ? { trends: withQuery('/dashboard/trends', { days, ...scopeParams }) }
            : {})
    };

    // Clients and team members only get their own ticket data;
    // team/organization reports are for Super Admin and Team Leads.
    if (role === 'super_admin' || role === 'administrator') {
        requests.sla = withQuery('/dashboard/sla', scopeParams);
        requests.performance = withQuery('/dashboard/performance', {
            days,
            ...scopeParams
        });
        requests.organizations = withQuery('/dashboard/organizations', {
            page,
            limit: 10,
            ...(organizationId ? { organizationId } : {})
        });
        requests.teams = withQuery('/dashboard/teams', {
            page,
            limit: 20,
            ...scopeParams
        });
    }

    // Per-member workload for the Team Lead or selected team.
    if (role === 'administrator' || (role === 'super_admin' && teamId)) {
        requests.team = withQuery('/dashboard/team', scopeParams);
    }

    const entries = Object.entries(requests);

    const results = await Promise.allSettled(
        entries.map(async ([key, endpoint]) => {
            const response = await apiRequest(
                endpoint, { signal }
            );

            if (response?.success !== true || !response.data) {
                throw new Error('Invalid dashboard response.');
            }

            return response.data;
        })
    );

    const data = {};
    const errors = {};

    results.forEach((result, index) => {
        const key = entries[index][0];

        if (result.status === 'fulfilled') {
            data[key] = result.value;
        } else {
            errors[key] = result.reason?.message ||
                'Unable to load information.';
        }
    });

    return { data, errors };
}

export async function getDashboardOrganizations(params = {}, signal) {
    const response = await apiRequest(
        withQuery('/dashboard/organizations', params),
        { signal }
    );

    if (response?.success !== true || !response.data) {
        throw new Error('Invalid organization report response.');
    }

    return response.data;
}

export async function getDashboardTeams(params = {}, signal) {
    const response = await apiRequest(
        withQuery('/dashboard/teams', params),
        { signal }
    );

    if (response?.success !== true || !response.data) {
        throw new Error('Invalid team report response.');
    }

    return response.data;
}

export async function getTeamWorkload(paramsOrSignal = {}, maybeSignal) {
    const isSignal = paramsOrSignal instanceof AbortSignal;
    const params = isSignal ? {} : (paramsOrSignal || {});
    const signal = isSignal ? paramsOrSignal : maybeSignal;

    const response = await apiRequest(
        withQuery('/dashboard/team', params),
        { signal }
    );

    if (response?.success !== true || !response.data) {
        throw new Error('Invalid team response.');
    }

    return response.data;
}
