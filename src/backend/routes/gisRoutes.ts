import { Router } from 'express';
import {
  AuthenticatedRequest,
  loadRoleScopedCollectionDocs,
  requireAuth,
  requireRole,
} from '../middleware/authMiddleware.ts';
import { firestoreListCollection } from '../services/firestoreRestService.ts';
import {
  reverseGeocodeWithNominatim,
  searchAddressWithNominatim,
} from '../services/geocodingService.ts';
import { MUNICIPAL_DEPARTMENTS, MUNICIPAL_WARDS } from '../../shared/catalog.ts';
import { Department, Ward } from '../../shared/types.ts';

export const gisRoutes = Router();

gisRoutes.get(
  '/complaints',
  requireAuth,
  requireRole('authority', 'admin'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const token = req.firebaseIdToken!;
      const { category, priority, wardId, status } = req.query as Record<string, string>;
      let markers = await loadRoleScopedCollectionDocs<Record<string, unknown>>(
        'gis_markers',
        req.user!,
        token,
        500
      );

      if (category && category !== 'All') markers = markers.filter((c) => c.category === category);
      if (priority && priority !== 'All') markers = markers.filter((c) => c.priority === priority);
      if (wardId && wardId !== 'All') markers = markers.filter((c) => c.wardId === wardId);
      if (status && status !== 'All') markers = markers.filter((c) => c.status === status);

      res.json({
        complaints: markers,
        geoJsonNotice:
          req.user!.role === 'authority'
            ? 'Displaying WGS84 markers scoped to your authorized department or ward.'
            : 'Coordinates are real WGS84 points stored in Secure Cloud Database.',
      });
    } catch (err) {
      next(err);
    }
  }
);

gisRoutes.get('/wards', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const token = req.firebaseIdToken!;
    const [fsWards, fsDepts] = await Promise.all([
      firestoreListCollection<Ward>('wards', token, 100, {
        field: 'active',
        op: 'EQUAL',
        value: true,
      }),
      firestoreListCollection<Department>('departments', token, 100, {
        field: 'active',
        op: 'EQUAL',
        value: true,
      }),
    ]);
    const wards = fsWards.length > 0 ? fsWards : MUNICIPAL_WARDS;
    const departments = fsDepts.length > 0 ? fsDepts : MUNICIPAL_DEPARTMENTS;

    res.json({
      wards,
      departments,
      isDemoBoundaryDataset: true,
      notice:
        'Displaying live ward metadata from Secure Cloud Database (with municipal reference boundaries).',
    });
  } catch (err) {
    next(err);
  }
});

gisRoutes.get('/geocode', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length < 3 || q.length > 200) {
      res.status(400).json({ error: 'Search query (q) must be between 3 and 200 characters.' });
      return;
    }
    const latRaw = req.query.lat !== undefined ? Number(req.query.lat) : undefined;
    const lngRaw = req.query.lng !== undefined ? Number(req.query.lng) : undefined;
    const bias =
      typeof latRaw === 'number' &&
      typeof lngRaw === 'number' &&
      Number.isFinite(latRaw) &&
      Number.isFinite(lngRaw)
        ? { lat: latRaw, lng: lngRaw }
        : undefined;

    const result = await searchAddressWithNominatim(q, bias);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

gisRoutes.get('/reverse-geocode', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      res.status(400).json({ error: 'Valid latitude and longitude coordinates are required.' });
      return;
    }

    const result = await reverseGeocodeWithNominatim(lat, lng);
    res.json(result);
  } catch (err) {
    next(err);
  }
});
