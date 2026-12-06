import { readFile } from 'node:fs/promises';
import { corpusPatEnvName } from '../../../scripts/lib/corpus-repository.mjs';
import {
  extractGoogleErrorReason,
  isRetryableRcFetchStatus,
  RC_FETCH_ATTEMPTS,
  RC_FETCH_TIMEOUT_MS,
  rcFetchBackoffMs,
} from '../load-rc-env.mjs';
import { fetchWithRefTimeout } from './fetch-with-ref-timeout.mjs';
import { getServiceAccountAccessToken } from './google-service-account-token.mjs';
import { REMOTE_CONFIG_SCOPE, remoteConfigTemplateUrl } from './remote-config-template-url.mjs';

export function readCorpusGitHubPat(env = process.env, dependencies) {
  return readGitHubPat('firebase-server', corpusPatEnvName(env), env, dependencies);
}

export function readSitePublisherGitHubPat(env = process.env, dependencies) {
  return readGitHubPat('firebase', 'GITHUB_PAT', env, dependencies);
}

async function readGitHubPat(namespace, parameterName, env, {
  fetchImpl = fetch,
  getAccessToken = getServiceAccountAccessToken,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  try {
    let accessToken = env.CORPUS_REMOTE_CONFIG_ACCESS_TOKEN;
    let projectId = env.CORPUS_REMOTE_CONFIG_PROJECT_ID;

    if (!accessToken) {
      const credentials = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON
        || await readFile(env.GOOGLE_APPLICATION_CREDENTIALS, 'utf8'));
      // external_account (WIF) non porta `project_id`: lo danno le variabili di google-github-actions/auth.
      projectId = credentials.project_id || env.GOOGLE_CLOUD_PROJECT || env.GCLOUD_PROJECT || env.GCP_PROJECT_ID;
      accessToken = await getAccessToken(credentials, REMOTE_CONFIG_SCOPE);
    }

    if (typeof projectId !== 'string' || !projectId.trim()) throw new Error('firebase_project_missing');

    const endpoint = new URL(remoteConfigTemplateUrl(projectId, namespace));
    if (namespace === 'firebase-server') endpoint.searchParams.set('project', `projects/${projectId}`);
    let template;
    let lastError;
    for (let attempt = 1; attempt <= RC_FETCH_ATTEMPTS; attempt += 1) {
      let response;
      let bodyText;
      try {
        response = await fetchWithRefTimeout(endpoint, {
          headers: { Authorization: `Bearer ${accessToken}` },
        }, RC_FETCH_TIMEOUT_MS, fetchImpl);
        bodyText = await response.text();
      } catch (error) {
        // Match the dependency-free loader: transient network failures and
        // timeouts get the same bounded retry budget as transient HTTP errors.
        lastError = error;
        if (attempt < RC_FETCH_ATTEMPTS) await sleepImpl(rcFetchBackoffMs(attempt));
        continue;
      }

      if (response.ok) {
        template = JSON.parse(bodyText);
        break;
      }

      const reason = response.status === 403 ? extractGoogleErrorReason(bodyText) : null;
      lastError = new Error('server_remote_config_unavailable');
      if (!isRetryableRcFetchStatus(response.status, reason)) throw lastError;
      if (attempt < RC_FETCH_ATTEMPTS) await sleepImpl(rcFetchBackoffMs(attempt));
    }
    if (template === undefined) throw lastError || new Error('server_remote_config_unavailable');

    const containers = [template, ...Object.values(template.parameterGroups ?? {})];
    const parameter = containers.find(({ parameters }) => Object.hasOwn(parameters ?? {}, parameterName));
    const token = parameter?.parameters[parameterName]?.defaultValue?.value;
    if (typeof token !== 'string' || !token.trim()) throw new Error('corpus_pat_missing');
    return token.trim();
  } catch {
    // Neither the response body nor the service account may enter diagnostics.
    throw new Error(namespace === 'firebase-server'
      ? 'corpus_server_remote_config_auth_unavailable'
      : 'site_publisher_remote_config_auth_unavailable');
  }
}
