package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
)

func TestReturnVehicleMileageValidation(t *testing.T) {
	store, err := loadStore(filepath.Join(t.TempDir(), "store.json"))
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(withCORS(routes(store)))
	defer server.Close()

	var vehicles struct {
		Vehicles []Vehicle `json:"vehicles"`
	}
	doJSON(t, http.MethodGet, server.URL+"/api/vehicles", nil, &vehicles, http.StatusOK)
	vehicle := vehicles.Vehicles[0]

	createPayload := createRequestPayload{
		Requester:   "TestUser",
		Department:  "QA",
		Phone:       "13800000001",
		Destination: "Office",
		Purpose:     "Test",
		VehicleType: vehicle.Type,
		StartAt:     "2026-06-23T09:00",
		EndAt:       "2026-06-23T17:00",
	}
	var created RentalRequest
	doJSON(t, http.MethodPost, server.URL+"/api/requests", createPayload, &created, http.StatusCreated)
	doJSON(t, http.MethodPost, server.URL+"/api/requests/"+created.ID+"/approve", actionPayload{Actor: "Lead", Note: "ok"}, &struct{}{}, http.StatusOK)
	doJSON(t, http.MethodPost, server.URL+"/api/requests/"+created.ID+"/dispatch", actionPayload{Actor: "Dispatcher", VehicleID: vehicle.ID, Note: "ok"}, &struct{}{}, http.StatusOK)

	var errResp map[string]string
	doJSON(t, http.MethodPost, server.URL+"/api/requests/"+created.ID+"/return", actionPayload{Actor: "Dispatcher", Mileage: vehicle.Mileage - 100}, &errResp, http.StatusBadRequest)
	if errResp["error"] == "" {
		t.Fatal("expected mileage validation error")
	}
	t.Logf("validation error as expected: %s", errResp["error"])

	var errResp2 map[string]string
	doJSON(t, http.MethodPost, server.URL+"/api/requests/"+created.ID+"/return", actionPayload{Actor: "Dispatcher", Mileage: 0}, &errResp2, http.StatusBadRequest)
	if errResp2["error"] == "" {
		t.Fatal("expected empty mileage error")
	}
}

func TestRentalRequestApprovalDispatchReturnFlow(t *testing.T) {
	store, err := loadStore(filepath.Join(t.TempDir(), "store.json"))
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(withCORS(routes(store)))
	defer server.Close()

	var vehicles struct {
		Vehicles []Vehicle `json:"vehicles"`
	}
	doJSON(t, http.MethodGet, server.URL+"/api/vehicles", nil, &vehicles, http.StatusOK)
	if len(vehicles.Vehicles) == 0 {
		t.Fatal("expected seeded vehicles")
	}
	vehicle := vehicles.Vehicles[0]

	createPayload := createRequestPayload{
		Requester:   "ApiUser",
		Department:  "Ops",
		Phone:       "13800000000",
		Destination: "Depot",
		Purpose:     "Check",
		VehicleType: vehicle.Type,
		StartAt:     "2026-06-22T09:00",
		EndAt:       "2026-06-22T11:00",
	}
	var created RentalRequest
	doJSON(t, http.MethodPost, server.URL+"/api/requests", createPayload, &created, http.StatusCreated)
	if created.Status != "pending" {
		t.Fatalf("created status = %s, want pending", created.Status)
	}

	var approved RentalRequest
	doJSON(t, http.MethodPost, server.URL+"/api/requests/"+created.ID+"/approve", actionPayload{Actor: "Lead", Note: "ok"}, &approved, http.StatusOK)
	if approved.Status != "approved" {
		t.Fatalf("approved status = %s, want approved", approved.Status)
	}

	var dispatched RentalRequest
	doJSON(t, http.MethodPost, server.URL+"/api/requests/"+created.ID+"/dispatch", actionPayload{Actor: "Dispatcher", VehicleID: vehicle.ID, Note: "ok"}, &dispatched, http.StatusOK)
	if dispatched.Status != "dispatched" || dispatched.VehicleID != vehicle.ID {
		t.Fatalf("dispatch result = %#v", dispatched)
	}

	returnMileage := vehicle.Mileage + 320
	var completed RentalRequest
	doJSON(t, http.MethodPost, server.URL+"/api/requests/"+created.ID+"/return", actionPayload{Actor: "Dispatcher", Note: "done", Mileage: returnMileage}, &completed, http.StatusOK)
	if completed.Status != "completed" {
		t.Fatalf("completed status = %s, want completed", completed.Status)
	}
	if completed.ReturnMileage != returnMileage {
		t.Fatalf("completed returnMileage = %d, want %d", completed.ReturnMileage, returnMileage)
	}
	if completed.MileageDelta != returnMileage-vehicle.Mileage {
		t.Fatalf("completed mileageDelta = %d, want %d", completed.MileageDelta, returnMileage-vehicle.Mileage)
	}

	var vehiclesAfter struct {
		Vehicles []Vehicle `json:"vehicles"`
	}
	doJSON(t, http.MethodGet, server.URL+"/api/vehicles", nil, &vehiclesAfter, http.StatusOK)
	for _, v := range vehiclesAfter.Vehicles {
		if v.ID == vehicle.ID && v.Mileage != returnMileage {
			t.Fatalf("vehicle mileage = %d, want %d", v.Mileage, returnMileage)
		}
	}

	var overview map[string]any
	doJSON(t, http.MethodGet, server.URL+"/api/overview", nil, &overview, http.StatusOK)
	if overview["completed"].(float64) != 1 || int(overview["availableCars"].(float64)) != len(vehicles.Vehicles) {
		t.Fatalf("unexpected overview: %#v", overview)
	}
	histories, ok := overview["mileageHistories"].([]any)
	if !ok || len(histories) == 0 {
		t.Fatalf("expected mileageHistories in overview")
	}
}

func doJSON(t *testing.T, method, url string, payload any, target any, wantStatus int) {
	t.Helper()

	var body bytes.Buffer
	if payload != nil {
		if err := json.NewEncoder(&body).Encode(payload); err != nil {
			t.Fatal(err)
		}
	}

	req, err := http.NewRequest(method, url, &body)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != wantStatus {
		var errBody map[string]string
		_ = json.NewDecoder(resp.Body).Decode(&errBody)
		t.Fatalf("%s %s status = %d, want %d, body = %#v", method, url, resp.StatusCode, wantStatus, errBody)
	}
	if target != nil {
		if err := json.NewDecoder(resp.Body).Decode(target); err != nil {
			t.Fatal(err)
		}
	}
}
