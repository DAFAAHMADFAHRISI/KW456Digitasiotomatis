import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { GeoJSONFeatureCollection } from "../types/geospatial";

interface MapViewerProps {
  geojson: GeoJSONFeatureCollection | null;
}

export function MapViewer({ geojson }: MapViewerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.GeoJSON | null>(null);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current).setView([-6.1754, 106.827], 16);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 20,
      attribution: "&copy; OpenStreetMap contributors",
    }).addTo(map);

    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (layerRef.current) {
      map.removeLayer(layerRef.current);
      layerRef.current = null;
    }

    if (!geojson || geojson.features.length === 0) return;

    const layer = L.geoJSON(geojson as unknown as GeoJSON.GeoJsonObject, {
      style: {
        color: "#38bdf8",
        weight: 2,
        fillColor: "#0284c7",
        fillOpacity: 0.35,
      },
      onEachFeature: (feature, leafletLayer) => {
        const props = feature.properties as
          | GeoJSONFeatureCollection["features"][number]["properties"]
          | undefined;
        if (!props) return;

        const area = Number(props.area_sqm ?? 0).toLocaleString("id-ID");
        const perimeter = Number(props.perimeter_m ?? 0).toLocaleString("id-ID");
        leafletLayer.bindPopup(
          `<strong>${props.feature_name ?? props.feature_code}</strong><br/>` +
            `Kode: ${props.feature_code}<br/>` +
            `Tipe: ${props.feature_type}<br/>` +
            `Luas: ${area} m&sup2;<br/>` +
            `Keliling: ${perimeter} m<br/>` +
            `CRS: ${props.coordinate_system}<br/>` +
            `Status: ${props.validation_status}`
        );
      },
    }).addTo(map);

    layerRef.current = layer;
    const bounds = layer.getBounds();
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [40, 40] });
    }
  }, [geojson]);

  return <div ref={containerRef} className="map-canvas" />;
}
