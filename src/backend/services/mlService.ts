import { ENV } from '../config/env.ts';
import {
  AiPredictionResult,
  CIVIC_CATEGORIES,
  CivicCategory,
  ComplaintPriority,
  ComplaintRecord,
  DuplicateCandidate,
} from '../../shared/types.ts';
import { detectBaselineDuplicates, runBaselineClassifier } from './baselineClassifier.ts';

interface FastApiHealthPayload {
  status?: string;
  service?: string;
  modelLoaded?: boolean;
  vectorizerFound?: boolean;
  modelFound?: boolean;
  departmentMappingLoaded?: boolean;
  error?: string | null;
}

interface FastApiAnalyzePayload {
  predictedCategory?: string;
  rawPredictedCategory?: string;
  predictedSubCategory?: string | null;
  subCategorySource?: string;
  subCategoryNote?: string;
  predictedPriority?: string;
  recommendedDepartmentId?: string;
  recommendedDepartmentName?: string;
  confidence?: number | null;
  predictionSource?: string;
  matchedKeywords?: string[];
  explanation?: string;
  modelSource?: string;
  modelLabel?: string;
}

const VALID_PRIORITIES: ComplaintPriority[] = ['Low', 'Medium', 'High', 'Critical'];

async function callFastApi<T>(path: string, body: unknown): Promise<T | null> {
  if (!ENV.ML_SERVICE_URL) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetch(`${ENV.ML_SERVICE_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export const mlService = {
  async getHealth(): Promise<{
    configuredUrl: string | null;
    pythonServiceReachable: boolean;
    trainedModelReady: boolean;
    modelLoaded: boolean;
    departmentMappingLoaded: boolean;
    activeMode: 'python-fastapi-ml-service' | 'demonstration-baseline-classifier';
    lastCheckedAt: string;
    errorDetail: string | null;
  }> {
    const lastCheckedAt = new Date().toISOString();
    if (!ENV.ML_SERVICE_URL) {
      return {
        configuredUrl: null,
        pythonServiceReachable: false,
        trainedModelReady: false,
        modelLoaded: false,
        departmentMappingLoaded: false,
        activeMode: 'demonstration-baseline-classifier',
        lastCheckedAt,
        errorDetail:
          'ML_SERVICE_URL is not configured on the server; baseline heuristic classifier is handling text triage.',
      };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    try {
      const res = await fetch(`${ENV.ML_SERVICE_URL}/health`, { signal: controller.signal });
      if (!res.ok) {
        return {
          configuredUrl: ENV.ML_SERVICE_URL,
          pythonServiceReachable: false,
          trainedModelReady: false,
          modelLoaded: false,
          departmentMappingLoaded: false,
          activeMode: 'demonstration-baseline-classifier',
          lastCheckedAt,
          errorDetail: `ML service health endpoint returned HTTP ${res.status} (${res.statusText || 'unexpected status'}).`,
        };
      }

      const healthJson = (await res.json().catch(() => null)) as FastApiHealthPayload | null;
      const modelLoaded = Boolean(healthJson?.modelLoaded === true);
      const departmentMappingLoaded = Boolean(healthJson?.departmentMappingLoaded === true);
      const trainedModelReady = modelLoaded;

      return {
        configuredUrl: ENV.ML_SERVICE_URL,
        pythonServiceReachable: true,
        trainedModelReady,
        modelLoaded,
        departmentMappingLoaded,
        activeMode: trainedModelReady
          ? 'python-fastapi-ml-service'
          : 'demonstration-baseline-classifier',
        lastCheckedAt,
        errorDetail: trainedModelReady
          ? null
          : healthJson?.error ||
            'Python FastAPI service is reachable, but trained TF-IDF + Logistic Regression artifacts (.joblib) are not loaded.',
      };
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Connection failed';
      const detail =
        err instanceof Error && err.name === 'AbortError'
          ? 'Health check request timed out after 2000ms.'
          : rawMsg.slice(0, 240);
      return {
        configuredUrl: ENV.ML_SERVICE_URL,
        pythonServiceReachable: false,
        trainedModelReady: false,
        modelLoaded: false,
        departmentMappingLoaded: false,
        activeMode: 'demonstration-baseline-classifier',
        lastCheckedAt,
        errorDetail: `Unable to reach configured ML service (${detail}).`,
      };
    } finally {
      clearTimeout(timer);
    }
  },

  async analyzeComplaint(input: {
    title: string;
    description: string;
    category?: string;
    latitude?: number;
    longitude?: number;
  }): Promise<AiPredictionResult> {
    const remote = await callFastApi<FastApiAnalyzePayload>('/predict/analyze', {
      title: input.title,
      description: input.description,
      latitude: input.latitude,
      longitude: input.longitude,
    });

    if (
      remote &&
      remote.predictionSource === 'trained_ml_model' &&
      remote.predictedCategory &&
      CIVIC_CATEGORIES.includes(remote.predictedCategory as CivicCategory)
    ) {
      const priority: ComplaintPriority = VALID_PRIORITIES.includes(
        remote.predictedPriority as ComplaintPriority
      )
        ? (remote.predictedPriority as ComplaintPriority)
        : 'Medium';

      const confidence =
        typeof remote.confidence === 'number' && Number.isFinite(remote.confidence)
          ? Number(Math.max(0, Math.min(1, remote.confidence)).toFixed(4))
          : null;

      return {
        predictedCategory: remote.predictedCategory as CivicCategory,
        predictedSubCategory:
          typeof remote.predictedSubCategory === 'string' && remote.predictedSubCategory.trim()
            ? remote.predictedSubCategory.trim()
            : null,
        subCategoryNote:
          typeof remote.subCategoryNote === 'string' ? remote.subCategoryNote : undefined,
        predictedPriority: priority,
        recommendedDepartmentId: remote.recommendedDepartmentId || 'dept_general',
        recommendedDepartmentName:
          remote.recommendedDepartmentName || 'General Municipal Grievance Cell',
        confidence,
        predictionSource: 'trained_ml_model',
        modelSource: 'python-fastapi-ml-service',
        modelLabel:
          remote.modelLabel || 'TF-IDF + Logistic Regression (Trained ML Model)',
        matchedKeywords: Array.isArray(remote.matchedKeywords) ? remote.matchedKeywords : [],
        explanation:
          remote.explanation ||
          `TF-IDF + Logistic Regression model classified complaint as ${remote.predictedCategory}.`,
      };
    }

    return runBaselineClassifier(input.title, input.description, input.category);
  },

  async checkDuplicates(
    input: {
      title: string;
      description: string;
      category: CivicCategory;
      latitude: number;
      longitude: number;
    },
    existingComplaints: ComplaintRecord[]
  ): Promise<{ candidates: DuplicateCandidate[]; modelSource: string }> {
    const remote = await callFastApi<{ candidates: DuplicateCandidate[]; modelSource: string }>(
      '/predict/duplicate-check',
      {
        ...input,
        existingComplaints: existingComplaints.map((c) => ({
          id: c.id,
          title: c.title,
          description: c.description,
          category: c.category,
          status: c.status,
          latitude: c.latitude,
          longitude: c.longitude,
          createdAt: c.createdAt,
        })),
      }
    );
    if (remote && Array.isArray(remote.candidates)) {
      return {
        candidates: remote.candidates,
        modelSource: 'python-fastapi-ml-service',
      };
    }
    return {
      candidates: detectBaselineDuplicates(input, existingComplaints),
      modelSource: 'demonstration-baseline-classifier',
    };
  },
};
