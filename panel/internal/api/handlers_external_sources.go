package api

import (
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"github.com/ladderairport/panel/internal/store"
	"github.com/ladderairport/panel/internal/subscription"
)

func validateWebsiteURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Host == "" {
		return "", fmt.Errorf("官网地址格式不正确，需要包含 http:// 或 https://")
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", fmt.Errorf("官网地址仅支持 http:// 或 https://")
	}
	return u.String(), nil
}

func (s *Server) handleListExternalSources(w http.ResponseWriter, r *http.Request) {
	list, err := s.Store.ListExternalSources()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, list)
}

type createExternalSourceBody struct {
	Name               string            `json:"name"`
	URL                string            `json:"url"`
	WebsiteURL         string            `json:"website_url"`
	Headers            map[string]string `json:"headers"`
	Enabled            *bool             `json:"enabled"`
	RefreshIntervalSec *int              `json:"refresh_interval_sec"`
	ExpireAtUnix       *int64            `json:"expire_at_unix"`
	ExpireManual       *bool             `json:"expire_manual"`
	TrafficTotalBytes  *int64            `json:"traffic_total_bytes"`
	TrafficUsedBytes   *int64            `json:"traffic_used_bytes"`
	TrafficManual      *bool             `json:"traffic_manual"`
}

func (s *Server) handleCreateExternalSource(w http.ResponseWriter, r *http.Request) {
	var body createExternalSourceBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeDecodeError(w, err)
		return
	}
	name := strings.TrimSpace(body.Name)
	rawURL := strings.TrimSpace(body.URL)
	if name == "" {
		writeError(w, http.StatusBadRequest, "必须提供名称")
		return
	}
	if rawURL == "" {
		writeError(w, http.StatusBadRequest, "必须提供 URL")
		return
	}
	websiteURL, err := validateWebsiteURL(body.WebsiteURL)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	enabled := true
	if body.Enabled != nil {
		enabled = *body.Enabled
	}
	interval := int(subscription.DefaultRefreshInterval.Seconds())
	if body.RefreshIntervalSec != nil {
		if *body.RefreshIntervalSec < 0 {
			writeError(w, http.StatusBadRequest, "刷新间隔不能为负数")
			return
		}
		interval = *body.RefreshIntervalSec
	}
	var expireAt int64
	var expireManual bool
	if body.ExpireAtUnix != nil {
		if *body.ExpireAtUnix < 0 {
			writeError(w, http.StatusBadRequest, "过期时间不能为负数")
			return
		}
		expireAt = *body.ExpireAtUnix
		expireManual = expireAt > 0
	}
	if body.ExpireManual != nil {
		expireManual = *body.ExpireManual
		if !expireManual {
			expireAt = 0
		}
	}
	var trafficTotal, trafficUsed int64
	var trafficManual bool
	if body.TrafficTotalBytes != nil {
		if *body.TrafficTotalBytes < 0 {
			writeError(w, http.StatusBadRequest, "套餐总流量不能为负数")
			return
		}
		trafficTotal = *body.TrafficTotalBytes
	}
	if body.TrafficUsedBytes != nil {
		if *body.TrafficUsedBytes < 0 {
			writeError(w, http.StatusBadRequest, "已用流量不能为负数")
			return
		}
		trafficUsed = *body.TrafficUsedBytes
	}
	if trafficTotal > 0 || trafficUsed > 0 {
		trafficManual = true
	}
	if body.TrafficManual != nil {
		trafficManual = *body.TrafficManual
		if !trafficManual {
			trafficTotal = 0
			trafficUsed = 0
		}
	}
	src := &store.ExternalSource{
		Name:               name,
		URL:                rawURL,
		WebsiteURL:         websiteURL,
		Headers:            body.Headers,
		Enabled:            enabled,
		RefreshIntervalSec: interval,
		ExpireAtUnix:       expireAt,
		ExpireManual:       expireManual,
		TrafficTotalBytes:  trafficTotal,
		TrafficUsedBytes:   trafficUsed,
		TrafficManual:      trafficManual,
	}
	if src.Headers == nil {
		src.Headers = map[string]string{}
	}
	if err := s.Store.CreateExternalSource(src); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	// Best-effort initial refresh so preview works immediately.
	if s.Aggregator != nil && src.Enabled {
		_ = s.Aggregator.RefreshSource(r.Context(), src.ID)
		if updated, err := s.Store.GetExternalSource(src.ID); err == nil {
			src = updated
		}
	}
	src.CachedBody = ""
	writeJSON(w, http.StatusCreated, src)
}

func (s *Server) handleUpdateExternalSource(w http.ResponseWriter, r *http.Request) {
	id := pathID(r)
	existing, err := s.Store.GetExternalSource(id)
	if err != nil {
		if isNotFound(err) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	var body struct {
		Name               *string           `json:"name"`
		URL                *string           `json:"url"`
		WebsiteURL         *string           `json:"website_url"`
		Headers            map[string]string `json:"headers"`
		Enabled            *bool             `json:"enabled"`
		RefreshIntervalSec *int              `json:"refresh_interval_sec"`
		ExpireAtUnix       *int64            `json:"expire_at_unix"`
		ExpireManual       *bool             `json:"expire_manual"`
		TrafficTotalBytes  *int64            `json:"traffic_total_bytes"`
		TrafficUsedBytes   *int64            `json:"traffic_used_bytes"`
		TrafficManual      *bool             `json:"traffic_manual"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeDecodeError(w, err)
		return
	}
	if body.Name != nil && strings.TrimSpace(*body.Name) != "" {
		existing.Name = strings.TrimSpace(*body.Name)
	}
	if body.URL != nil && strings.TrimSpace(*body.URL) != "" {
		existing.URL = strings.TrimSpace(*body.URL)
	}
	if body.WebsiteURL != nil {
		websiteURL, err := validateWebsiteURL(*body.WebsiteURL)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		existing.WebsiteURL = websiteURL
	}
	if body.Headers != nil {
		existing.Headers = body.Headers
	}
	if body.Enabled != nil {
		existing.Enabled = *body.Enabled
	}
	if body.RefreshIntervalSec != nil {
		if *body.RefreshIntervalSec < 0 {
			writeError(w, http.StatusBadRequest, "刷新间隔不能为负数")
			return
		}
		existing.RefreshIntervalSec = *body.RefreshIntervalSec
	}
	if body.ExpireAtUnix != nil {
		if *body.ExpireAtUnix < 0 {
			writeError(w, http.StatusBadRequest, "过期时间不能为负数")
			return
		}
		existing.ExpireAtUnix = *body.ExpireAtUnix
		if body.ExpireManual == nil {
			existing.ExpireManual = *body.ExpireAtUnix > 0
		}
	}
	if body.ExpireManual != nil {
		existing.ExpireManual = *body.ExpireManual
		if !existing.ExpireManual && body.ExpireAtUnix == nil {
			existing.ExpireAtUnix = 0
		}
	}
	if body.TrafficTotalBytes != nil {
		if *body.TrafficTotalBytes < 0 {
			writeError(w, http.StatusBadRequest, "套餐总流量不能为负数")
			return
		}
		existing.TrafficTotalBytes = *body.TrafficTotalBytes
	}
	if body.TrafficUsedBytes != nil {
		if *body.TrafficUsedBytes < 0 {
			writeError(w, http.StatusBadRequest, "已用流量不能为负数")
			return
		}
		existing.TrafficUsedBytes = *body.TrafficUsedBytes
	}
	if body.TrafficManual != nil {
		existing.TrafficManual = *body.TrafficManual
		if !existing.TrafficManual && body.TrafficTotalBytes == nil && body.TrafficUsedBytes == nil {
			existing.TrafficTotalBytes = 0
			existing.TrafficUsedBytes = 0
		}
	} else if body.TrafficTotalBytes != nil || body.TrafficUsedBytes != nil {
		existing.TrafficManual = existing.TrafficTotalBytes > 0 || existing.TrafficUsedBytes > 0
	}
	if err := s.Store.UpdateExternalSource(existing); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	updated, err := s.Store.GetExternalSource(id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	updated.CachedBody = ""
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleDeleteExternalSource(w http.ResponseWriter, r *http.Request) {
	id := pathID(r)
	if err := s.Store.DeleteExternalSource(id); err != nil {
		if isNotFound(err) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleRefreshExternalSource(w http.ResponseWriter, r *http.Request) {
	id := pathID(r)
	if _, err := s.Store.GetExternalSource(id); err != nil {
		if isNotFound(err) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if s.Aggregator == nil {
		writeError(w, http.StatusServiceUnavailable, "订阅聚合器尚未配置")
		return
	}
	if err := s.Aggregator.RefreshSource(r.Context(), id); err != nil {
		src, _ := s.Store.GetExternalSource(id)
		if src != nil {
			src.CachedBody = ""
			writeJSON(w, http.StatusBadGateway, map[string]any{
				"error":  err.Error(),
				"source": src,
			})
			return
		}
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	src, err := s.Store.GetExternalSource(id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	src.CachedBody = ""
	writeJSON(w, http.StatusOK, src)
}

func (s *Server) handlePreviewExternalSource(w http.ResponseWriter, r *http.Request) {
	id := pathID(r)
	src, err := s.Store.GetExternalSource(id)
	if err != nil {
		if isNotFound(err) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if s.Aggregator == nil {
		writeError(w, http.StatusServiceUnavailable, "订阅聚合器尚未配置")
		return
	}
	eps, warnings := s.Aggregator.EndpointsForSources(r.Context(), []store.ExternalSource{*src})
	// Mirror subscription rendering so the preview shows what clients get.
	eps, dropped := subscription.MergeEndpointsWithReport(nil, eps)
	warnings = append(warnings, subscription.DedupeWarnings(dropped)...)
	names := make([]string, 0, len(eps))
	for _, ep := range eps {
		names = append(names, ep.Name)
	}
	// Refresh status fields after possible sync fetch.
	if updated, err := s.Store.GetExternalSource(id); err == nil {
		src = updated
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"count":    len(eps),
		"names":    names,
		"warnings": warnings,
		"source": map[string]any{
			"id":                 src.ID,
			"name":               src.Name,
			"content_type":       src.ContentType,
			"cached_proxy_count": src.CachedProxyCount,
			"last_error":         src.LastError,
			"last_success_unix":  src.LastSuccessUnix,
		},
	})
}
