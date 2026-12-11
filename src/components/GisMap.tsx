import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import { ComplaintPriority, ComplaintStatus, Ward } from '../shared/types';

export interface MapComplaintPoint {
  id: string;
  title: string;
  category: string;
  priority: ComplaintPriority;
  status: ComplaintStatus;
  latitude: number;
  longitude: number;
  address: string;
  wardId: string;
  isDemoData?: boolean;
}

interface GisMapProps {
  complaints: MapComplaintPoint[];
  wards?: Ward[];
  showWardOverlay?: boolean;
  clusterMode?: boolean;
  densityMode?: boolean;
  heightClass?: string;
  selectedId?: string | null;
  pickLocationMode?: boolean;
  pickedCoords?: { lat: number; lng: number } | null;
  viewportCenter?: { lat: number; lng: number } | null;
  onPickLocation?: (lat: number, lng: number) => void;
  onSelectComplaint?: (id: string) => void;
}

const PRIORITY_COLORS: Record<ComplaintPriority, string> = {
  Critical: '#DC2626',
  High: '#D97706',
  Medium: '#059669',
  Low: '#0B3B2E',
};

function createDraggablePinIcon(): L.DivIcon {
  return L.divIcon({
    className: '',
    html: `<div style="position:relative;width:32px;height:40px;display:flex;align-items:flex-start;justify-content:center;cursor:grab;">
      <svg width="32" height="40" viewBox="0 0 32 40" fill="none" xmlns="http://www.w3.org/2000/svg" style="filter:drop-shadow(0 3px 6px rgba(11,59,46,0.35))">
        <path d="M16 1C7.716 1 1 7.716 1 16C1 26.8 14.3 38.2 15.1 38.88C15.62 39.32 16.38 39.32 16.9 38.88C17.7 38.2 31 26.8 31 16C31 7.716 24.284 1 16 1Z" fill="#0B3B2E" stroke="#FFFFFF" stroke-width="2"/>
        <circle cx="16" cy="15.5" r="5.5" fill="#10B981" stroke="#FFFFFF" stroke-width="2"/>
      </svg>
    </div>`,
    iconSize: [32, 40],
    iconAnchor: [16, 39],
    tooltipAnchor: [0, -34],
  });
}

export const GisMap: React.FC<GisMapProps> = ({
  complaints,
  wards = [],
  showWardOverlay = false,
  clusterMode = false,
  densityMode = false,
  heightClass = 'h-[420px]',
  selectedId,
  pickLocationMode = false,
  pickedCoords,
  viewportCenter,
  onPickLocation,
  onSelectComplaint,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const pickMarkerRef = useRef<L.Marker | null>(null);
  const onPickLocationRef = useRef(onPickLocation);
  onPickLocationRef.current = onPickLocation;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const initialCenter: [number, number] = pickedCoords
      ? [pickedCoords.lat, pickedCoords.lng]
      : viewportCenter
      ? [viewportCenter.lat, viewportCenter.lng]
      : complaints.length > 0
      ? [complaints[0].latitude, complaints[0].longitude]
      : [12.9716, 77.5946];

    const map = L.map(containerRef.current, {
      center: initialCenter,
      zoom: pickedCoords ? 16 : 12,
      scrollWheelZoom: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    const layerGroup = L.layerGroup().addTo(map);
    mapRef.current = map;
    layerRef.current = layerGroup;

    return () => {
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
      pickMarkerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const handleClick = (e: L.LeafletMouseEvent) => {
      if (pickLocationMode && onPickLocationRef.current) {
        onPickLocationRef.current(
          Number(e.latlng.lat.toFixed(6)),
          Number(e.latlng.lng.toFixed(6))
        );
      }
    };

    map.on('click', handleClick);
    return () => {
      map.off('click', handleClick);
    };
  }, [pickLocationMode]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !pickLocationMode || pickedCoords || !viewportCenter) return;
    map.setView([viewportCenter.lat, viewportCenter.lng], Math.min(map.getZoom(), 13), {
      animate: true,
    });
  }, [viewportCenter, pickedCoords, pickLocationMode]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (!pickedCoords) {
      if (pickMarkerRef.current) {
        pickMarkerRef.current.remove();
        pickMarkerRef.current = null;
      }
      return;
    }

    if (pickMarkerRef.current) {
      pickMarkerRef.current.setLatLng([pickedCoords.lat, pickedCoords.lng]);
      pickMarkerRef.current.setTooltipContent(
        `Pinned: ${pickedCoords.lat.toFixed(5)}, ${pickedCoords.lng.toFixed(5)}`
      );
    } else {
      const marker = L.marker([pickedCoords.lat, pickedCoords.lng], {
        draggable: pickLocationMode,
        icon: createDraggablePinIcon(),
      }).addTo(map);
      marker.bindTooltip(
        pickLocationMode
          ? `Pinned: ${pickedCoords.lat.toFixed(5)}, ${pickedCoords.lng.toFixed(5)} (drag to adjust)`
          : `Location: ${pickedCoords.lat.toFixed(5)}, ${pickedCoords.lng.toFixed(5)}`
      );
      marker.on('dragend', () => {
        const pos = marker.getLatLng();
        if (onPickLocationRef.current) {
          onPickLocationRef.current(Number(pos.lat.toFixed(6)), Number(pos.lng.toFixed(6)));
        }
      });
      pickMarkerRef.current = marker;
    }

    if (pickLocationMode) {
      map.setView([pickedCoords.lat, pickedCoords.lng], Math.max(map.getZoom(), 16), {
        animate: true,
      });
    }
  }, [pickedCoords, pickLocationMode]);

  useEffect(() => {
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!map || !layer) return;

    layer.clearLayers();

    if (showWardOverlay && wards.length > 0) {
      for (const ward of wards) {
        const count = complaints.filter((c) => c.wardId === ward.id).length;
        const circle = L.circle([ward.centerLat, ward.centerLng], {
          radius: 1300,
          color: '#0B3B2E',
          weight: 1,
          dashArray: '4 4',
          fillColor: '#059669',
          fillOpacity: densityMode ? Math.min(0.45, 0.08 + count * 0.06) : 0.06,
        });
        circle.bindTooltip(
          `<strong>${ward.name}</strong><br/>${ward.zone} · ${count} complaint(s)<br/><em>Demo boundary approximation</em>`
        );
        circle.addTo(layer);
      }
    }

    if (clusterMode && complaints.length > 0) {
      // Lightweight spatial grid clustering (~1.1km grid cells)
      const buckets = new Map<string, MapComplaintPoint[]>();
      for (const c of complaints) {
        const key = `${Math.round(c.latitude * 100)}:${Math.round(c.longitude * 100)}`;
        const arr = buckets.get(key) || [];
        arr.push(c);
        buckets.set(key, arr);
      }
      buckets.forEach((group) => {
        if (group.length === 1) {
          const item = group[0];
          const color = PRIORITY_COLORS[item.priority] || '#059669';
          const marker = L.circleMarker([item.latitude, item.longitude], {
            radius: selectedId === item.id ? 10 : 7,
            color: '#ffffff',
            weight: 2,
            fillColor: color,
            fillOpacity: 0.92,
          });
          marker.bindPopup(
            `<div style="min-width:200px">
              <div style="font-size:11px;color:#525252">${item.id} · ${item.priority}</div>
              <div style="font-weight:600;color:#0B3B2E;margin:2px 0">${item.title}</div>
              <div style="font-size:12px;color:#404040">${item.category} · ${item.status}</div>
            </div>`
          );
          marker.on('click', () => onSelectComplaint?.(item.id));
          marker.addTo(layer);
        } else {
          const avgLat = group.reduce((s, x) => s + x.latitude, 0) / group.length;
          const avgLng = group.reduce((s, x) => s + x.longitude, 0) / group.length;
          const clusterIcon = L.divIcon({
            html: `<div style="width:34px;height:34px;border-radius:9999px;background:#0B3B2E;color:#fff;border:2px solid #fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:12px;box-shadow:0 2px 6px rgba(0,0,0,0.25)">${group.length}</div>`,
            className: '',
            iconSize: [34, 34],
            iconAnchor: [17, 17],
          });
          const m = L.marker([avgLat, avgLng], { icon: clusterIcon });
          m.bindTooltip(`${group.length} clustered complaints — click to zoom in`);
          m.on('click', () => {
            map.setView([avgLat, avgLng], Math.min(16, map.getZoom() + 2));
          });
          m.addTo(layer);
        }
      });
    } else {
      for (const item of complaints) {
        const color = PRIORITY_COLORS[item.priority] || '#059669';
        if (densityMode) {
          L.circle([item.latitude, item.longitude], {
            radius: 320,
            color: 'transparent',
            fillColor: color,
            fillOpacity: 0.22,
          }).addTo(layer);
        }
        const marker = L.circleMarker([item.latitude, item.longitude], {
          radius: selectedId === item.id ? 11 : 7.5,
          color: selectedId === item.id ? '#0B3B2E' : '#ffffff',
          weight: selectedId === item.id ? 3 : 2,
          fillColor: color,
          fillOpacity: 0.92,
        });
        marker.bindPopup(
          `<div style="min-width:210px">
            <div style="font-size:11px;color:#525252">${item.id} · ${item.priority}</div>
            <div style="font-weight:600;color:#0B3B2E;margin:2px 0">${item.title}</div>
            <div style="font-size:12px;color:#404040">${item.category} · ${item.status}</div>
            <div style="font-size:11px;color:#737373;margin-top:4px">${item.address}</div>
          </div>`
        );
        marker.on('click', () => onSelectComplaint?.(item.id));
        marker.addTo(layer);
      }
    }
  }, [complaints, wards, showWardOverlay, clusterMode, densityMode, selectedId, onSelectComplaint]);

  return (
    <div className="relative rounded-xl overflow-hidden border border-neutral-200 bg-neutral-100">
      <div ref={containerRef} className={`w-full ${heightClass}`} />
      {pickLocationMode && (
        <div className="absolute bottom-3 left-3 z-[400] bg-white/95 border border-neutral-200 rounded-lg px-3 py-1.5 text-xs font-medium text-[#0B3B2E] shadow-sm">
          {pickedCoords
            ? 'Drag the pin or click the map to adjust exact position'
            : 'Click anywhere on the map to pin the complaint location'}
        </div>
      )}
    </div>
  );
};
