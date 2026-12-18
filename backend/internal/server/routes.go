package server

import "net/http"

func (s *Server) registerAdminRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/admin/dashboard", s.handleDashboard)

	mux.HandleFunc("GET /api/admin/providers", s.handleListProviders)
	mux.HandleFunc("POST /api/admin/providers", s.handleCreateProvider)
	mux.HandleFunc("PUT /api/admin/providers/{id}", s.handleUpdateProvider)
	mux.HandleFunc("DELETE /api/admin/providers/{id}", s.handleDeleteProvider)
	mux.HandleFunc("POST /api/admin/providers/{id}/import", s.handleImportProvider)
	mux.HandleFunc("GET /api/admin/providers/{id}/import", s.handleProviderImportStatus)

	mux.HandleFunc("GET /api/admin/library", s.handleLibraryList)
	mux.HandleFunc("GET /api/admin/provider-items/{id}", s.handleProviderItemDetail)
	mux.HandleFunc("POST /api/admin/provider-items/{id}/episodes", s.handleFetchItemEpisodes)

	mux.HandleFunc("GET /api/admin/collections", s.handleListCollections)
	mux.HandleFunc("POST /api/admin/collections", s.handleCreateCollection)
	mux.HandleFunc("POST /api/admin/collections/order", s.handleOrderCollections)
	mux.HandleFunc("GET /api/admin/collections/{id}", s.handleCollectionDetail)
	mux.HandleFunc("PUT /api/admin/collections/{id}", s.handleRenameCollection)
	mux.HandleFunc("DELETE /api/admin/collections/{id}", s.handleDeleteCollection)
	mux.HandleFunc("POST /api/admin/collections/{id}/items", s.handleAddCollectionItem)
	mux.HandleFunc("POST /api/admin/collections/{id}/items/bulk", s.handleBulkAddCollectionItems)
	mux.HandleFunc("DELETE /api/admin/collections/{id}/items/{mediaId}", s.handleRemoveCollectionItem)
	mux.HandleFunc("POST /api/admin/collections/{id}/order", s.handleOrderCollectionItems)

	mux.HandleFunc("POST /api/admin/media/{id}/sources", s.handleAddMediaSource)
	mux.HandleFunc("DELETE /api/admin/media/{id}/sources/{sourceId}", s.handleDeleteMediaSource)
	mux.HandleFunc("POST /api/admin/media/{id}/sources/order", s.handleOrderMediaSources)

	mux.HandleFunc("GET /api/admin/devices", s.handleAdminDevices)
	mux.HandleFunc("POST /api/admin/devices/{id}/approve", s.handleApproveDevice)
	mux.HandleFunc("POST /api/admin/devices/{id}/deny", s.handleDenyDevice)
	mux.HandleFunc("POST /api/admin/devices/{id}/revoke", s.handleRevokeDevice)
	mux.HandleFunc("PUT /api/admin/devices/{id}", s.handleUpdateDevice)
	mux.HandleFunc("DELETE /api/admin/devices/{id}", s.handleDeleteDevice)

	mux.HandleFunc("GET /api/admin/testers", s.handleListTesters)
	mux.HandleFunc("POST /api/admin/testers", s.handleCreateTester)
	mux.HandleFunc("DELETE /api/admin/testers/{id}", s.handleDeleteTester)

	mux.HandleFunc("POST /api/admin/tests", s.handleCreateTestJob)
	mux.HandleFunc("GET /api/admin/tests/jobs", s.handleListTestJobs)
	mux.HandleFunc("GET /api/admin/tests/jobs/{id}", s.handleTestJobDetail)
	mux.HandleFunc("POST /api/admin/tests/jobs/{id}/cancel", s.handleCancelTestJob)
}

func (s *Server) registerAppRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/app/manifest", s.handleAppManifest)
	mux.HandleFunc("GET /api/app/collections/{id}", s.handleAppCollection)
	mux.HandleFunc("GET /api/app/media/{id}", s.handleAppMedia)
	mux.HandleFunc("GET /api/app/me", s.handleAppMe)
	mux.HandleFunc("POST /api/app/media/{id}/favorite", s.handleAppFavorite)
	mux.HandleFunc("POST /api/app/progress", s.handleAppProgress)
	mux.HandleFunc("POST /api/app/heartbeat", s.handleAppHeartbeat)
	mux.HandleFunc("POST /api/app/events", s.handleAppEvent)
	mux.HandleFunc("POST /api/app/play", s.handleAppPlay)
}

func (s *Server) registerTesterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/tester/heartbeat", s.handleTesterHeartbeat)
	mux.HandleFunc("POST /api/tester/claim", s.handleTesterClaim)
	mux.HandleFunc("POST /api/tester/jobs/{id}/items/{itemId}/resolve", s.handleTesterResolve)
	mux.HandleFunc("POST /api/tester/jobs/{id}/items/{itemId}/result", s.handleTesterResult)
	mux.HandleFunc("POST /api/tester/jobs/{id}/complete", s.handleTesterComplete)
}
